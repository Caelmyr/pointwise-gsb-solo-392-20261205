# ReedCut

A local editor for mono PCM recordings. Open a file or the teaching whistle, select a time range and a frequency band, and render one of three drafts:

- **Rectangular attenuation** — the original time/frequency rectangle with a remaining-level percentage.
- **Band removal** — extracts the selected band from the original analysis frames and subtracts that same part from the repair, weighted by a linear fade at each end.
- **Band shift** — moves the extracted band to another frequency band within the same time interval, removing it from its original band first. The shift may be a fractional number of hertz; phase advances continuously with the original sample timeline instead of restarting at zero phase in every short window.

Subtraction and insertion share one per-sample weight: zero outside the selected time, linear ramps of the chosen fade length at both ends, one across the middle. PCM outside the selected time is bit-for-bit unchanged, and every render keeps the original duration and sample rate.

A shift is only accepted when all of these hold. Otherwise the reason is reported, no shifted audio is produced, and the original plus the removal draft stay available for comparison:

- the target band stays strictly inside DC (0 Hz) and Nyquist;
- the target band does not overlap the original band;
- the target band's RMS in the **original source** over the selected time is at or below your occupancy limit (never measured on a result that already contains the moved cue).

Audition the original and any current draft, download the current draft as WAV, and download a JSON shift record listing the source band, target band, requested and applied frequency difference, time interval, fades, original-source occupancy, acceptance and rejection reasons. Changing the region, frequency difference, fade or source invalidates every earlier draft immediately.

Start `python3 -m http.server 21392 --bind 127.0.0.1` from this directory and open `http://127.0.0.1:21392/`. Run `node --test --test-reporter=tap` for the test suite. The workbench uses no packages or remote services.

The teaching file (`scripts/make-teaching-sample.mjs` regenerates it) is synthetic: two seconds at 8 kHz, mono, with three continuous steady sines — 625 Hz at amplitude 0.075, 1000 Hz at 0.30, and 1312.5 Hz at 0.20. The demo preselects 0.4–1.6 s, the 975–1025 Hz band, 0.05 s fades, a +203.75 Hz shift and a 0.05 occupancy limit. Upload values must be mono 16-bit PCM, 8 kHz to 48 kHz, with at most 480,000 samples.

The analysis uses 512 sample Hann windows at 128 sample spacing. Time selection includes the start and excludes the end at window centers. Frequency selection includes bins between the limits and below or at Nyquist. Renders use the unchanged complex phases and normalized overlap-add; the shifted band uses an analytic one-sided reconstruction with continuous sample-time phase.
