# ReedCut

A local editor for attenuating a rectangle in a real mono PCM recording. Open a file or the teaching whistle, enter a time range and a frequency range, and render. Audition the original, repair and difference, or download the current repaired WAV.

Start `python3 -m http.server 21392 --bind 127.0.0.1` from this directory and open `http://127.0.0.1:21392/`. Run `node --test --test-reporter=tap` for the test suite. The workbench uses no packages or remote services.

The teaching file is synthetic, two seconds at 8 kHz. It contains steady tones at 250 and 625 Hz, a whistle moving from roughly 890 Hz to 1445 Hz between 0.416 and 1.520 seconds, and a tone at 1250 Hz between 0.55 and 1.05 seconds. Upload values must be mono 16-bit PCM, 8 kHz to 48 kHz, with at most 480,000 samples.

The analysis uses 512 sample Hann windows at 128 sample spacing. Time selection includes the start and excludes the end at window centers. Frequency selection includes bins between the limits and below or at Nyquist. Windows overlap and may extend outside the selected times. The render uses the unchanged complex phases and normalized overlap. All audition modes use the current source and the same length.
