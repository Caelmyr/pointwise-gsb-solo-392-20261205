// Real influence of an attenuation render on the time-frequency grid.
//
// The nominal selection is a rectangle of STFT cells (frame centers inside the
// time range, bins inside the frequency range). Each analysis frame is a Hann
// window of `grid.size` samples centered on its frame center, so the samples a
// render can actually change extend half a window past the selected times on
// both sides. Two revisions whose selections merely touch at a time edge still
// have overlapping windows, and the master must reason from that true footprint
// rather than from the drawn rectangle.

export function cellKey(frame, bin, binCount) {
  return frame * binCount + bin;
}

export function revisionCells(grid, mask) {
  const binCount = grid.size / 2 + 1;
  const frameIndexes = [];
  const cells = new Set();
  grid.frames.forEach((frame, index) => {
    if (frame.center >= mask.a && frame.center < mask.b) {
      frameIndexes.push(index);
      for (let bin = mask.first; bin <= mask.last; bin++) cells.add(cellKey(index, bin, binCount));
    }
  });
  return {binCount, frameIndexes, cells};
}

// Footprint of one rendered revision on the shared source grid.
//  - frameIndexes: STFT frames whose selected cells are attenuated
//  - cells:       every attenuated positive-frequency cell (mirror bins implied)
//  - span:        PCM sample range touched by the windows of those frames
export function influence(grid, mask) {
  const {binCount, frameIndexes, cells} = revisionCells(grid, mask);
  let start = grid.length;
  let end = 0;
  for (const index of frameIndexes) {
    const frame = grid.frames[index];
    start = Math.min(start, Math.max(0, frame.start));
    end = Math.max(end, Math.min(grid.length, frame.start + grid.size));
  }
  if (!frameIndexes.length) { start = 0; end = 0; }
  return {binCount, frameIndexes, cells, span: {start, end}};
}

// How two real footprints relate.
//  - conflict:    they write the same time-frequency cell, so naive combining
//                 double-attenuates it and a verdict is required
//  - edge:        no shared cell, but the analysis windows overlap across the
//                 adjacent time edge: safe to combine exactly, yet the overlap
//                 is the near-edge protected zone that can move on each side
//  - independent: neither cells nor touched samples intersect
export function classifyPair(left, right) {
  let sharedCells = 0;
  for (const key of left.cells) if (right.cells.has(key)) sharedCells++;
  const overlap = left.span.start < right.span.end && right.span.start < left.span.end
    ? {start: Math.max(left.span.start, right.span.start), end: Math.min(left.span.end, right.span.end)}
    : null;
  const kind = sharedCells ? 'conflict' : (overlap ? 'edge' : 'independent');
  return {kind, sharedCells, overlap};
}

// Frames whose windows reach into a revision's touched span but whose cells the
// revision never selected. These are the protected frames at the near edges.
export function edgeFrames(grid, footprint) {
  const modified = new Set(footprint.frameIndexes);
  const result = [];
  grid.frames.forEach((frame, index) => {
    if (modified.has(index)) return;
    const frameStart = Math.max(0, frame.start);
    const frameEnd = Math.min(grid.length, frame.start + grid.size);
    if (frameStart < footprint.span.end && footprint.span.start < frameEnd) result.push(index);
  });
  return result;
}
