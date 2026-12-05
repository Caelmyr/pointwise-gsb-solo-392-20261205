// Deterministic 8 kHz mono patrol fixtures and their ground truth.
// Scenario A extends the teaching whistle into a long recording with a
// short sweep, a protected 1250 Hz tone, blank stretches and distractors.
// Scenario B replaces the spread events with two close weak steady tones.

export const RATE = 8000;
export const DURATION = 60;
export const SAMPLES = RATE * DURATION;

export function mulberry32(seed) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6D2B79F5) >>> 0;
    let value = state;
    value = Math.imul(value ^ (value >>> 15), value | 1);
    value ^= value + Math.imul(value ^ (value >>> 7), value | 61);
    return ((value ^ (value >>> 14)) >>> 0) / 4294967296;
  };
}

function addTone(pcm, rate, {start, end, frequency, amplitude}) {
  const a = Math.round(start * rate), b = Math.round(end * rate);
  const ramp = Math.max(1, Math.round(0.012 * rate));
  for (let n = a; n < b && n < pcm.length; n++) {
    let envelope = 1;
    if (n - a < ramp) envelope = (n - a) / ramp;
    if (b - n < ramp) envelope = (b - n) / ramp;
    pcm[n] += amplitude * envelope * Math.sin(2 * Math.PI * frequency * (n - a) / rate);
  }
}

function addSweep(pcm, rate, {start, end, from, to, amplitude}) {
  const a = Math.round(start * rate), b = Math.round(end * rate);
  const ramp = Math.max(1, Math.round(0.01 * rate));
  const span = b - a;
  for (let n = a; n < b && n < pcm.length; n++) {
    const u = (n - a) / span;
    const phase = 2 * Math.PI * (from * u * span / rate + (to - from) * 0.5 * u * u * span / rate);
    let envelope = 1;
    if (n - a < ramp) envelope = (n - a) / ramp;
    if (b - n < ramp) envelope = (b - n) / ramp;
    pcm[n] += amplitude * envelope * Math.sin(phase);
  }
}

function addTransient(pcm, rate, {at, frequency, amplitude}) {
  const center = Math.round(at * rate);
  const span = Math.round(0.05 * rate);
  for (let n = center - span; n <= center + span; n++) {
    if (n < 0 || n >= pcm.length) continue;
    const u = (n - center) / span;
    const envelope = Math.exp(-3.2 * u * u);
    pcm[n] += amplitude * envelope * Math.sin(2 * Math.PI * frequency * (n - center) / rate);
  }
}

function build(events, {noise, seed}) {
  const pcm = new Float64Array(SAMPLES);
  const random = mulberry32(seed);
  for (let n = 0; n < SAMPLES; n++) {
    // Approximate Gaussian noise via two uniforms, mean zero.
    pcm[n] = noise * (random() + random() - 1);
  }
  for (const event of events) {
    if (event.kind === 'tone') addTone(pcm, RATE, event);
    else if (event.kind === 'sweep') addSweep(pcm, RATE, event);
    else addTransient(pcm, RATE, event);
  }
  // Keep the 16-bit PCM range safe.
  let peak = 0;
  for (let n = 0; n < SAMPLES; n++) peak = Math.max(peak, Math.abs(pcm[n]));
  if (peak > 0.9) for (let n = 0; n < SAMPLES; n++) pcm[n] *= 0.9 / peak;
  return Float64Array.from(pcm);
}

export function scenarioA() {
  const events = [
    {kind:'tone', start:6,   end:9,    frequency:250,  amplitude:0.10},
    {kind:'sweep', start:14, end:15.2, from:700, to:1500, amplitude:0.16},
    {kind:'tone', start:24, end:28,   frequency:1250, amplitude:0.14, protected:true,  label:'protected 1250 Hz'},
    {kind:'transient', at:36.4, frequency:1800, amplitude:0.18},
    {kind:'tone', start:47, end:49.4, frequency:900,  amplitude:0.09},
  ];
  const mustCover = [
    {start:23.7, end:28.3, reason:'protected 1250 Hz alarm must not be missed'},
    {start:13.7, end:15.5, reason:'short sweep window must not be missed'},
  ];
  const ignore = [
    {start:30, end:34, reason:'documented blank'},
    {start:51, end:57, reason:'documented blank'},
  ];
  return {
    name:'scenario-a-long-patrol',
    rate:RATE, duration:DURATION,
    pcm:build(events, {noise:0.015, seed:392801}),
    events, mustCover, ignore,
  };
}

export function scenarioB() {
  const events = [
    {kind:'tone', start:10, end:14, frequency:1250, amplitude:0.05, protected:true, label:'weak 1250 Hz'},
    {kind:'tone', start:10, end:14, frequency:1310, amplitude:0.05, protected:true, label:'weak 1310 Hz'},
    {kind:'sweep', start:30, end:31.1, from:800, to:1600, amplitude:0.12},
    {kind:'tone', start:44, end:47, frequency:420, amplitude:0.08},
  ];
  const mustCover = [
    {start:9.7, end:14.3, reason:'two close weak tones must both be located'},
  ];
  const ignore = [
    {start:18, end:26, reason:'documented blank'},
    {start:50, end:58, reason:'documented blank'},
  ];
  return {
    name:'scenario-b-close-tones',
    rate:RATE, duration:DURATION,
    pcm:build(events, {noise:0.02, seed:392802}),
    events, mustCover, ignore,
  };
}
