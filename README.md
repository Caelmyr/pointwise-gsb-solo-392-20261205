# ReedCut

A local editor for attenuating sound in a real mono PCM recording. Open a file or the teaching whistle, then render one or both of two repairs and audition them against the original:

- **Rectangle** — a time and frequency box attenuated by a remaining level, the original repair.
- **Sweep line** — the center frequency is interpolated between anchors placed on the source spectrum, and a half-width and remaining level are applied along that line in every analysis window. A **keep band** can be protected over a time and frequency range; bins where the line band meets the band are yielded to the band and listed in the workspace.

Every render is invalidated by an edit to its own source, anchors, regions or gains, so a version that has not been recomputed is never offered as current. Switching source invalidates both.

Start `python3 -m http.server 21392 --bind 127.0.0.1` from this directory and open `http://127.0.0.1:21392/`. Run `node --test --test-reporter=tap` for the test suite. The workbench uses no packages or remote services.

The teaching file is synthetic, two seconds at 8 kHz. It contains steady tones at 250 and 625 Hz, a whistle moving from roughly 890 Hz to 1445 Hz between 0.416 and 1.520 seconds, and a tone at 1250 Hz between 0.55 and 1.05 seconds. Upload values must be mono 16-bit PCM, 8 kHz to 48 kHz, with at most 480,000 samples.

The analysis uses 512 sample Hann windows at 128 sample spacing. A window center belongs to a selection when it is at or after the start and before the end. A bin belongs to a frequency range when its frequency is at or above the low edge and at or below the high edge, up to Nyquist. Windows overlap and may extend outside the selected times. The render uses the unchanged complex phases and normalized overlap. All audition modes use the current source and the same length.

## The teaching checks

The demo fills in the anchors 0.416 s / 890 Hz, 0.768 s / 1068 Hz, 1.120 s / 1244 Hz and 1.520 s / 1445 Hz with a 55 Hz half-width and 9 % remaining level, protects 0.55–1.05 s and 1234.375–1265.625 Hz, and sets the rectangle to 0.416–1.52 s and 835–1500 Hz at 9 %. The measurements are single projections at the interpolated frequency (or the fixed 1250 Hz reference), one per analysis window, over 0.64–0.92 s and again over 1.24–1.42 s. The swept version should leave at most 22 % of the whistle and at least 90 % of the 1250 Hz tone; the rectangle loses the tone. Both measurements use the moving projection so a fixed single bin cannot stand in for a result.

## Downloads

Each current render offers its repaired WAV and the difference WAV. The record JSON lists the source format, the settings, every analysis window with the suppressed bins and their frequencies, the windows and bins yielded to the kept band, and the measurement windows with the original and both versions' mean projections and ratios. All WAV output keeps the source rate and sample count.
