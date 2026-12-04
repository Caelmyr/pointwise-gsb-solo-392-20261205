# ReedCut

A local editor for mono PCM recordings. It keeps the original short-time spectrum repair tools (rectangle attenuation in a spectrogram) and adds **ReedCut clipping restoration (削顶恢复)**: two true restoration drafts from the same original PCM, with explicit detection rules, phase/fit validation, per-frame reports, audition A/B/difference, and parameter projects that reopen with the same source.

Start `python3 -m http.server 21392 --bind 127.0.0.1` from this directory and open `http://127.0.0.1:21392/`. Run `node --test --test-reporter=tap` for the test suite (42 tests, including the 57-check ReedCut teaching acceptance scenario). The workbench uses no packages or remote services.

## Time-frequency repair (existing tool)

Open a file or the teaching whistle, enter a time range and a frequency range, and render. Audition the original, repair and difference, or download the current repaired WAV.

The teaching file is synthetic, two seconds at 8 kHz. It contains steady tones at 250 and 625 Hz, a whistle moving from roughly 890 Hz to 1445 Hz between 0.416 and 1.520 seconds, and a tone at 1250 Hz between 0.55 and 1.05 seconds. Upload values must be mono 16-bit PCM, 8 kHz to 48 kHz, with at most 480,000 samples.

The analysis uses 512 sample Hann windows at 128 sample spacing. Time selection includes the start and excludes the end at window centers. Frequency selection includes bins between the limits and below or at Nyquist. Windows overlap and may extend outside the selected times. The render uses the unchanged complex phases and normalized overlap. All audition modes use the current source and the same length.

## ReedCut clipping restoration

The recording device cuts high and low peaks into two asymmetric exact flat codes. In the **Clipping restoration** panel load the ReedCut teaching clip (`data/reedcut-8k-1s.wav`, one click) or open any mono 16-bit WAV, then set:

- **Check window** `[start, end)` in sample frames and the two exact **flat codes** (positive/high and negative/low integer codes as they appear in the recording).
- **Protection range** `[start, end)`: every sample here is copied from the source, including flat-top samples.
- **Draft 1 — period reference**: an unclipped reference segment `[refStart, refStart+length)`, the period in samples and a phase offset `g` where frame `n` has phase `(n − g) mod period`. Each defect takes the reference sample of its own frame phase. A reference that does not cover a required phase blocks the draft and lists the missing phases and frames.
- **Draft 2 — component fit**: stable component frequencies in Hz. Sine/cosine coefficients are fitted by least squares on the still-normal samples of the check window (all window samples except run≥2 flat candidates). Each defect is reconstructed at its original sample time `t = n / rate`. Too few samples, a rank-deficient design, a value outside signed 16-bit range, or a result conflicting with the clipping direction blocks the draft; nothing is re-clamped to hide the conflict.

Detection only treats a point as a possible clipped defect when it belongs to a run of **at least two consecutive samples exactly equal to the same flat code** inside the window. Isolated threshold codes, protection samples, other window samples and everything outside the window are preserved sample by sample.

Each draft card reports the number of changed frames, every contiguous changed segment `[start, end)`, the number of protected candidates skipped and threshold samples kept, and the restored peak/valley (with frames); the fit card also reports coefficients, amplitude/phase, training count, rank and residual. Audition switches Original / Draft 1 / Draft 2 / Difference 1 / Difference 2. Downloads are strict PCM16 WAV files containing the exact integer codes.

**Parameter projects.** *Save params project* downloads a `reedcut-project.json` containing both drafts' parameters, the source identity fingerprint and the embedded source WAV. *Open project* restores source and parameters in one step; a parameter-only project applies when the currently open WAV has the matching fingerprint and otherwise asks for the same source. Any change to the source, protection range or any restoration field makes previously generated drafts stale: their download is refused until rebuilt (the frozen report stays visible for inspection).

### Teaching scenario and acceptance check

Generate the deterministic teaching recording (8 kHz, one second):

```
node scripts/make-reedcut-fixture.mjs
```

It writes `data/reedcut-8k-1s.wav` and `data/reedcut-teaching.json`. The signal is

```
12500·sin(2π·500·t + 0.15) + 4500·cos(2π·875·t + 0.3),  t = n/8000
```

quantized to the nearest signed 16-bit code, with integer codes clamped to `[-8500, 9000]` on `[3200, 4800)` (the protection `[3700, 3720)` is a workbench guarantee; the recording itself contains its eight flat-top samples).

The acceptance protocol is implemented in `scripts/reedcut-acceptance.mjs` and run by:

```
node scripts/verify-reedcut.mjs
```

It asserts 57 checks, including: both the 64-sample reference `[3008,3072)` (period 64, phase 0) and the 500/875 Hz fit change exactly **643 frames** across **173 segments**; the eight flat samples inside protection (four `+9000` at 3700–3702 and 3714, four `−8500` at 3706–3709) are untouched; restored peaks/valleys cross `+9000` / `−8500` and all codes fit int16; a 48-frame reference with the same 64-sample period is blocked with missing phases `{52,53,54,58,59,60,61}` and 168 uncovered frames and cannot be downloaded; parameter/source edits invalidate old downloads; and a saved project reopens with the same source and reproduces identical draft codes.
