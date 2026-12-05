# ReedCut

A local editor for attenuating a rectangle in a real mono PCM recording. Open a file or the teaching whistle, enter a time range and a frequency range, and render. Audition the original, repair and difference, or download the current repaired WAV.

Start `python3 -m http.server 21392 --bind 127.0.0.1` from this directory and open `http://127.0.0.1:21392/`. Run `node --test --test-reporter=tap` for the test suite. The workbench uses no packages or remote services.

The teaching file is synthetic, two seconds at 8 kHz. It contains steady tones at 250 and 625 Hz, a whistle moving from roughly 890 Hz to 1445 Hz between 0.416 and 1.520 seconds, and a tone at 1250 Hz between 0.55 and 1.05 seconds. Upload values must be mono 16-bit PCM, 8 kHz to 48 kHz, with at most 480,000 samples.

The analysis uses 512 sample Hann windows at 128 sample spacing. Time selection includes the start and excludes the end at window centers. Frequency selection includes bins between the limits and below or at Nyquist. Windows overlap and may extend outside the selected times. The render uses the unchanged complex phases and normalized overlap. All audition modes use the current source and the same length.

## Live streaming repair

The **Live audition** panel (`src/stream.mjs`) runs the same mask on a mono PCM source delivered in unequal blocks, the way a sound card callback hands over audio. Nothing waits for the whole file: `push(block)` returns the samples that are already due, and `flush()` releases the tail.

The configured **max wait** is the algorithmic deadline in samples. A sample `j` is released as soon as sample `j + deadline` has arrived; the engine reports it as `algorithmicWaitSamples`, independent of how the blocks are split. The analysis is the same 512/128 Hann grid, so each sample is touched by frames centered up to 255 samples before and 256 after it.

- **Deadline ≥ 511** reproduces the offline render sample-for-sample for every block partition (covered by a test). No partial frames, no dry pass-through.
- **127 ≤ deadline < 511** still gives every released sample at least one covering frame under fine-grained delivery, but some leave before all their frames arrived. They are overlap-added from the frames available in time and normalized by the accumulated window weight, so amplitude stays correct even where coverage is partial. `partialSamples` counts them.
- **Deadline below the coverage floor, or a badly aligned block**, can leave a sample that no buildable frame reaches in time. The floor is 127 samples (the first frame needs 256 samples to build and the first release happens on the second frame, 128 samples later); an irregular block can push a handful of early samples below it even at a larger deadline. Such a sample is emitted dry (the input sample unchanged) rather than as silence, and every such range is listed in `bypassRanges` with the lost scope made explicit.

Partial-coverage release is what makes the output slightly dependent on block alignment under tight deadlines: once a sample is released it cannot be revisited, so different partitions normalize it from a different available-frame set. At deadline 511 the difference is exactly zero; it grows as the deadline tightens and is bounded by unit amplitude. The steady 250 and 625 Hz lines sit below the 850 Hz band edge and are preserved in every regime; the in-band 1250 Hz line is attenuated with the whistle by design.

### Tail and truncation

`flush()` builds the same final zero-padded frames as the offline analyzer, so every received sample is fully repaired. The number of implicit zero-padding samples is reported as `zeroPadSamples` (256 for a full 8 kHz teaching file). If the source stops while the repair band is still active, mask time beyond the last received sample can never be applied; `unappliedMaskSeconds` states that lost scope explicitly instead of silently dropping it.

### Verification artifacts

`node tools/live-harness.mjs [outDir]` feeds the teaching whistle through four regimes and writes playable WAV files plus `report.json` into `live-out/` (default). Chunk boundaries deliberately straddle the point where the whistle crosses the protected 1250 Hz line near 1.13 s:

- `live-full-quality.wav` — deadline 511, bit-identical to the offline render.
- `live-tight-256.wav` — deadline 256 (32 ms), partial coverage, no clicks.
- `live-extreme-96.wav` — deadline 96 (12 ms), includes dry bypass ranges whose entry/exit edges produce the measured clicks.
- `live-truncated.wav` — deadline 256 with the final block cut 400 samples short; reports the 0.05 s unapplied mask tail.

Each WAV is re-read in the harness to confirm it round-trips at the declared rate and length. `src/metrics.mjs` measures whistle-band residual energy in dB, weak-line level change (windowed Goertzel), and discontinuities against the original's robust median jump. `node tools/browser-live-sim.mjs` exercises the in-page panel headlessly and writes its downloadable WAV to `live-out/browser-sim/`.
