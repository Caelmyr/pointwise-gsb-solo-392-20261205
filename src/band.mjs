import {overlapAdd,overlapAddComplex} from './synthesis.mjs';

export function bandBins(grid,low,high) {
  if (![low,high].every(Number.isFinite) || low<0 || high<=low || high>grid.rate/2) {
    throw new Error('Choose a valid source frequency band between 0 Hz and Nyquist.');
  }
  const first=Math.ceil(low*grid.size/grid.rate);
  const last=Math.floor(high*grid.size/grid.rate);
  if (first>last) throw new Error('The frequency band is narrower than one analysis bin.');
  return {first,last};
}

// Per-sample linear crossfade weight: 0 outside [start,end), linear ramps of
// `fade` seconds at each end, 1 across the middle. Subtraction and insertion
// share this exact weight.
export function envelope(grid,start,end,fade) {
  const length=grid.length, rate=grid.rate;
  if (![start,end,fade].every(Number.isFinite) || start<0 || end<=start || end>length/rate ||
      fade<0 || fade*2>end-start+1e-12) {
    throw new Error('Choose a valid time range and fades whose total fits inside it.');
  }
  const a=start*rate, b=end*rate, f=fade*rate;
  const weight=new Float64Array(length);
  for (let n=0;n<length;n++) {
    if (n<a || n>=b) continue;
    if (f>0 && n<a+f) weight[n]=(n-a)/f;
    else if (f>0 && n>=b-f) weight[n]=(b-n)/f;
    else weight[n]=1;
  }
  return weight;
}

function bandSpectrum(frame,first,last,analytic) {
  const real=new Float64Array(frame.real.length);
  const imag=new Float64Array(frame.real.length);
  for (let k=first;k<=last;k++) {
    // A one-sided spectrum doubles its positive bins so the real part of the
    // analytic signal equals the real band signal reconstructed from both
    // conjugate halves.
    const scale=analytic ? 2 : 1;
    real[k]=frame.real[k]*scale; imag[k]=frame.imag[k]*scale;
    if (!analytic) {
      const mirror=(real.length-k)%real.length;
      if (mirror!==k) {real[mirror]=frame.real[mirror]; imag[mirror]=frame.imag[mirror];}
    }
  }
  return {real,imag};
}

// Real band-only signal reconstructed from the original analysis frames.
export function extractBand(grid,low,high) {
  const {first,last}=bandBins(grid,low,high);
  return overlapAdd(grid,frame=>bandSpectrum(frame,first,last,false));
}

// Analytic band signal: positive bins only, so Re(analytic) equals the real
// extracted band while Im(analytic) is its quadrature partner.
export function extractAnalytic(grid,low,high) {
  const {first,last}=bandBins(grid,low,high);
  if (first<1 || last>grid.size/2-1) throw new Error('A shifted band must stay strictly inside DC and Nyquist.');
  return overlapAddComplex(grid,frame=>bandSpectrum(frame,first,last,true));
}

// RMS of the target band measured from the ORIGINAL signal over the selected
// time interval (never from a result that already contains the moved cue).
export function targetOccupancy(grid,low,high,start,end) {
  const band=extractBand(grid,low,high);
  const from=Math.max(0,Math.round(start*grid.rate));
  const to=Math.min(grid.length,Math.round(end*grid.rate));
  let sum=0, count=0;
  for (let n=from;n<to;n++) {sum+=band[n]**2; count++;}
  return count ? Math.sqrt(sum/count) : 0;
}

// Removal draft: original minus the weighted extracted source band. Samples
// outside the selected time stay bit-for-bit identical.
export function removeBand(grid,{start,end,low,high,fade}) {
  const band=extractBand(grid,low,high);
  const weight=envelope(grid,start,end,fade);
  const removed=new Float64Array(grid.length);
  const render=new Float64Array(grid.length);
  for (let n=0;n<grid.length;n++) {
    removed[n]=weight[n]*band[n];
    render[n]=grid.pcm[n]-removed[n];
  }
  return {render,removed,band,weight};
}

export function shiftBand(grid,{start,end,low,high,fade,shift,limit}) {
  if (!Number.isFinite(shift) || shift===0) throw new Error('Enter a nonzero frequency difference in hertz.');
  if (!Number.isFinite(limit) || limit<0) throw new Error('Enter a non-negative target-band occupancy limit.');
  const targetLow=low+shift, targetHigh=high+shift;
  const reasons=[];
  if (targetLow<=0) reasons.push('target band crosses DC (0 Hz)');
  if (targetHigh>=grid.rate/2) reasons.push(`target band crosses Nyquist (${grid.rate/2} Hz)`);
  if (!(targetLow>=high || targetHigh<=low)) reasons.push('target band overlaps the original band');

  // Occupancy comes from the original source only, and only when the target
  // band is a legal band; structural failures already explain the rejection.
  const targetValid = targetLow>=0 && targetHigh<=grid.rate/2 && targetHigh>targetLow;
  const rms=targetValid ? targetOccupancy(grid,targetLow,targetHigh,start,end) : 0;
  if (targetValid && rms>limit) reasons.push(`target band already holds ${rms.toFixed(4)} RMS, above the ${limit} limit`);

  const record={
    sourceBand:{lowHz:low,highHz:high},
    targetBand:{lowHz:targetLow,highHz:targetHigh},
    shiftRequestedHz:shift,
    shiftAppliedHz:reasons.length ? 0 : shift,
    time:{startSeconds:start,endSeconds:end},
    fadeSeconds:fade,
    occupancy:{measuredFrom:'original source',rms:Number(rms.toFixed(6)),limit},
    accepted:reasons.length===0,
    reasons,
  };
  if (reasons.length) return {accepted:false,record};

  const removal=removeBand(grid,{start,end,low,high,fade});
  const analytic=extractAnalytic(grid,low,high);
  const phaseStep=2*Math.PI*shift/grid.rate;
  const inserted=new Float64Array(grid.length);
  const render=new Float64Array(grid.length);
  for (let n=0;n<grid.length;n++) {
    // Phase advances with the original sample timeline, so it stays
    // continuous across analysis windows instead of resetting per frame.
    const angle=phaseStep*n;
    const shifted=analytic.real[n]*Math.cos(angle)-analytic.imag[n]*Math.sin(angle);
    inserted[n]=removal.weight[n]*shifted;
    render[n]=removal.render[n]+inserted[n];
  }
  return {accepted:true,render,inserted,removed:removal.removed,weight:removal.weight,record};
}
