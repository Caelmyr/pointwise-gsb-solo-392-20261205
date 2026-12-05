# ReedCut

A local editor for two-layer time/frequency repair of real mono PCM recordings. Layer 1 is the master repair on the work copy; layer 2 erases an approved narrow-band cue from the external release. Every export is audited against hard guarantees and shipped with a hash-bound seal manifest. Open a file, the teaching whistle, or build the two-tone interview fixture.

Start `python3 -m http.server 21392 --bind 127.0.0.1` from this directory and open `http://127.0.0.1:21392/`. Run `node --test --test-reporter=tap` for the test suite. The workbench uses no packages or remote services.

## Two layers, checked on both axes

Each layer is stored with its requested recording time and actual frequency, then pinned to what the transform really touches:

- **Time**: requested seconds, the frame centers selected, and the guard span in samples. Only samples inside a guard span may change.
- **Frequency**: requested hertz, the FFT bins selected, and the true bin-edge hertz at the source rate.

## Seam margin design

The ordinary long window (512 samples, 128 hop) uses the naive center rule: only frames whose center falls inside the requested time are masked. Because Hann windows overlap by 4×, the edge windows still contain cue energy, so the cue leaks across the seam. The audit measures this leakage in the half-window strips on each side.

The guarded plan switches to full-coverage frames (every window overlapping the cue time is masked) plus a **hard time guard**: the edge-frame window portions reachable by an overlapping interior frame are restored to their exact source samples. The effect is that:

- samples outside every guard span are bit-identical to the source (verified sample by sample);
- the seam strips lose their residual cue energy instead of leaking it.

Shorter windows shrink the time margin (fewer samples of guard span) but widen each bin, so the protected neighbor band loses more energy. The audit runs 512/256/128 windows under both the naive and guarded strategies and chooses the smallest-margin guarded plan that still meets all three guarantees:

1. cue remaining level at or below the cue floor;
2. protected neighbor-band loss at or below the allowed loss;
3. outside-span error at or below the error floor.

If no window satisfies the guarantees, sealing is refused.

## Sealed downloads

The downloadable package is the rendered WAV plus `reedcut-seal.json`, which carries SHA-256 hashes of both the source bytes and the rendered WAV, the per-layer time/frequency facts, every audit row, and the source-specific silence floor. The silence floor is recomputed for every loaded source and the seal is checked against the current source hash: after replacing the interview file, an old silence decision or seal never matches and cannot be used to stamp the new recording. Re-audit to produce a new seal.

## Two-tone fixture

`Build two-tone interview fixture` synthesizes a 2 s, 8 kHz mono interview carrier with two short tones three reference bins apart: a 2000 Hz cue and a protected 2046.875 Hz neighbor. The 3-bin cue mask leaves one bin of frequency margin for Hann-window leakage. Each tone has an 8 ms fade so it behaves like a real transient rather than a hard switch.

The teaching file is synthetic, two seconds at 8 kHz. It contains steady tones at 250 and 625 Hz, a whistle moving from roughly 890 Hz to 1445 Hz between 0.416 and 1.520 seconds, and a tone at 1250 Hz between 0.55 and 1.05 seconds. Upload values must be mono 16-bit PCM, 8 kHz to 48 kHz, with at most 480,000 samples.

The analysis default is 512 sample Hann windows at 128 sample spacing. The render uses unchanged complex phases and normalized overlap; the guarded export additionally restores every outside-span sample. All audition modes use the current source and the same length.
