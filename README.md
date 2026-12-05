# ReedCut

Two local, dependency-free workbenches for mono PCM recordings. They use no packages or remote services.

Start `python3 -m http.server 21392 --bind 127.0.0.1` from this directory:

- `index.html` — the **repair workbench**: attenuate a time/frequency rectangle and audition the result.
- `patrol.html` — the **patrol workbench**: locate alarms inside a fixed analysis budget without changing a single sample.

Run `node --test --test-reporter=tap` for the test suite.

## Patrol workbench

An inspector uploads a long 8 kHz mono recording, marks the intervals that must not be missed and the documented blanks that can be ignored, and sets a window-analysis budget. The workbench returns a clickable patrol map plus a conclusion in which every marked anomaly points back to the spectrum frame, the original samples and the resolution that actually measured it.

### Resolution levels

The budget unit is one windowed Hann FFT, counted as it is computed. Fewer, wider windows are cheap in time but coarse in frequency; narrow windows are spent only where they earn their cost.

| Level | Window / hop (samples) | Bin width at 8 kHz | Window duration | Role |
| --- | --- | --- | --- | --- |
| coarse | 256 / 128 | 31.25 Hz | 32 ms | full coverage outside ignored blanks; catches short events |
| medium | 512 / 128 | 15.625 Hz | 64 ms | time-accurate verification of short sweeps |
| fine | 1024 / 256 | 7.8125 Hz | 128 ms | resolving close steady tones and precise peak frequency |

### Modes

- **Guarantee protected intervals.** A coarse pass covers every non-ignored sample. Each must-cover interval is reserved a fine pass up front, and the run refuses to start if the budget cannot pay for that reservation. The remaining windows are spent on coarse candidates, loudest and protected first.
- **Full coverage map, finest affordable.** The workbench tries fine resolution across the whole recording; if that does not fit it falls back to medium, and finally to coarse, always staying inside the budget and stating the level it actually used.

### Detection and honesty rules

- Each frame's noise floor is a robust median/MAD estimate measured across its frequency bins, so a segment containing only a tone still gets a usable noise reference. Active cells form 8-connected components with minimum area and signal-to-noise guards.
- Steady components are split on real spectral valleys, so two close steady tones (the 1250/1310 Hz fixture, 60 Hz apart) resolve into separate fine findings. Sweeps are recognized from the peak-bin trajectory and measured at medium resolution.
- An anomaly seen only on the coarse map is reported **unverified**, never as a precise measurement. A heatmap color is not evidence; only a measured verification frame is.
- Every finding records its time range in seconds and original sample indices, its frequency band and interpolated peak, the level/window/hop and bin width used, and the actual peak spectrum frame with its local bins. Clicking a marker opens that evidence window and plays the unchanged original samples.

### Fixtures

`tools/generate-fixtures.mjs` writes two deterministic 60-second, 480,000-sample recordings into `data/`:

- `scenario-a-long-patrol.wav` extends the teaching material: a 250 Hz tone, a short 700→1500 Hz sweep, a protected 1250 Hz tone, a short 1800 Hz transient, a 900 Hz tone and two documented blanks.
- `scenario-b-close-tones.wav` replaces the spread events with two weak steady tones at 1250 and 1310 Hz, plus a sweep and a 420 Hz distractor.

## Repair workbench

The teaching file is synthetic, two seconds at 8 kHz. It contains steady tones at 250 and 625 Hz, a whistle moving from roughly 890 Hz to 1445 Hz between 0.416 and 1.520 seconds, and a tone at 1250 Hz between 0.55 and 1.05 seconds. Upload values must be mono 16-bit PCM, 8 kHz to 48 kHz, with at most 480,000 samples.

The repair analysis uses 512 sample Hann windows at 128 sample spacing. Time selection includes the start and excludes the end at window centers. Frequency selection includes bins between the limits and below or at Nyquist. Windows overlap and may extend outside the selected times. The render uses the unchanged complex phases and normalized overlap. All audition modes use the current source and the same length.
