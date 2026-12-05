# ReedCut

A local editor for attenuating a rectangle in a real mono PCM recording. Open a file or the teaching whistle, enter a time range and a frequency range, and render. Audition the original, repair and difference, or download the current repaired WAV.

Start `python3 -m http.server 21392 --bind 127.0.0.1` from this directory and open `http://127.0.0.1:21392/`. Run `node --test --test-reporter=tap` for the test suite. The workbench uses no packages or remote services.

The teaching file is synthetic, two seconds at 8 kHz. It contains steady tones at 250 and 625 Hz, a whistle moving from roughly 890 Hz to 1445 Hz between 0.416 and 1.520 seconds, and a tone at 1250 Hz between 0.55 and 1.05 seconds. Upload values must be mono 16-bit PCM, 8 kHz to 48 kHz, with at most 480,000 samples.

The analysis uses 512 sample Hann windows at 128 sample spacing. Time selection includes the start and excludes the end at window centers. Frequency selection includes bins between the limits and below or at Nyquist. Windows overlap and may extend outside the selected times. The render uses the unchanged complex phases and normalized overlap. All audition modes use the current source and the same length.

## Mastering workbench

Open `mastering.html` to combine several signed repairs of the same recording. Every submitted revision records its operator, its selected time-frequency cells, and its **real footprint**: the PCM sample range touched by the Hann windows of the selected STFT frames, which extends half a window past the drawn time edges.

Pairwise verdicts come from those footprints, not from the drawn rectangles:

- **independent** — no shared cells and no shared samples; always safe to combine.
- **adjacent edge** — no shared time-frequency cells, but the analysis windows overlap across a touching time edge. The combined render is still exact, and the workbench reports how much each side's solo render and the combined render move that near-edge overlap against the protected original.
- **conflict** — the revisions write the same time-frequency cells. A naive merge would attenuate them twice, so a verdict is required.

Two policies express the user's priority. *Coverage* keeps more repaired content by composing shared cells (the remaining levels multiply) and never blocks. *Protection* blocks a conflict until a human picks `rework`, `keep-left`, or `keep-right`, prioritizing avoidance of unexpected near-edge change. Manual verdicts reset whenever the policy changes.

Every master render is rebuilt in one pass from the **original grid** via a per-cell gain table; renders are never chained through another operator's output. Cell-disjoint revisions therefore combine exactly, as the linear sum of the individual edits. The protected-frame audit enumerates the STFT frames and samples that no active revision's window reaches and proves they return to the original tape (zero mismatches above numerical tolerance).

Each operator can withdraw their own revisions. A withdraw preview lists exactly which signatures are removed and which other operators' signatures are retained; the actual withdraw only flips the caller's revisions, so another operator's signed work can never be discarded by a restore-to-tape action. Reinstatement is restricted to the signing operator. Audition covers the original tape, the combined master, the difference, and any single revision's solo render rebuilt from the original grid.

The teaching demo presets reproduce the brief directly: two time-adjacent, different-band revisions whose windows overlap (Avery 0.416–0.900 s / 820–1080 Hz and Blake 0.900–1.520 s / 1080–1500 Hz), a genuinely independent control revision (0.10–0.35 s / 150–350 Hz), and an optional overlapping redo that produces a real shared-cell conflict.

## Tests

`node --test --test-reporter=tap` runs the WAV/FFT/mask/synthesis/revision mechanics, the mastering engine (footprints, pair verdicts, both policies, protected frames, edge movement, identity-checked withdraw and reinstate), and a headless DOM-shim test that drives the mastering page's event wiring.
