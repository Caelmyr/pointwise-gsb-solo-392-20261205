export function makeMask(grid,{start,end,low,high,gain}) {
  if (![start,end,low,high,gain].every(Number.isFinite) || start<0 || end<=start || end>grid.length/grid.rate ||
      low<0 || high<=low || high>grid.rate/2 || gain<0 || gain>1) {
    throw new Error('Choose a valid time and frequency range and a remaining-level percentage from 0 to 100.');
  }
  return {a:start*grid.rate,b:end*grid.rate,first:Math.ceil(low*grid.size/grid.rate),last:Math.floor(high*grid.size/grid.rate),gain};
}

export function scalePair({real,imag}, bin, gain) {
  const mirror = (real.length-bin)%real.length;
  real[bin]*=gain; imag[bin]*=gain;
  if(mirror!==bin) {real[mirror]*=gain; imag[mirror]*=gain;}
}

export function masked(frame,mask) {
  const result = {real:frame.real.slice(),imag:frame.imag.slice()};
  if (frame.center>=mask.a && frame.center<mask.b) {
    for(let bin=mask.first;bin<=mask.last;bin++) scalePair(result,bin,mask.gain);
  }
  return result;
}
