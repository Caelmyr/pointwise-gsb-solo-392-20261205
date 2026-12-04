export function rasterize(grid) {
  const image = document.createElement('canvas');
  image.width = grid.frames.length;
  image.height = grid.size / 2 + 1;
  const context = image.getContext('2d');
  const bitmap = context.createImageData(image.width, image.height);
  for (let index = 0; index < image.width; index++) {
    const {real, imag} = grid.frames[index];
    for (let bin = 0; bin < image.height; bin++) {
      const relative = Math.hypot(real[bin], imag[bin]) / grid.size;
      const intensity = Math.max(0, Math.min(1, (20 * Math.log10(relative + 1e-9) + 90) / 70));
      const offset = ((image.height - 1 - bin) * image.width + index) * 4;
      bitmap.data[offset] = 18 + 232 * intensity;
      bitmap.data[offset + 1] = 12 + 162 * intensity ** 1.6;
      bitmap.data[offset + 2] = 15 + 93 * intensity ** 2.6;
      bitmap.data[offset + 3] = 255;
    }
  }
  context.putImageData(bitmap, 0, 0);
  return image;
}

export function paintSpectrum({canvas, image, duration, nyquist, rectangle, line, anchors, published, hop, rate}) {
  const ratio = window.devicePixelRatio || 1;
  const width = canvas.clientWidth, height = canvas.clientHeight;
  canvas.width = Math.round(width * ratio);
  canvas.height = Math.round(height * ratio);
  if (!width || !height) return;
  const brush = canvas.getContext('2d');
  brush.scale(ratio, ratio);
  brush.imageSmoothingEnabled = false;
  brush.drawImage(image, 0, 0, width, height);
  const xAt = time => time / duration * width;
  const yAt = frequency => height - frequency / nyquist * height;
  if (rectangle) {
    brush.fillStyle = 'rgba(255,209,138,.14)';
    brush.fillRect(xAt(rectangle.start), yAt(rectangle.high),
      (rectangle.end - rectangle.start) / duration * width, (rectangle.high - rectangle.low) / nyquist * height);
    brush.strokeStyle = '#ffe0a2';
    brush.lineWidth = 1.5;
    brush.strokeRect(xAt(rectangle.start), yAt(rectangle.high),
      (rectangle.end - rectangle.start) / duration * width, (rectangle.high - rectangle.low) / nyquist * height);
  }
  if (line?.keep) {
    const {start, end, low, high} = line.keep;
    brush.fillStyle = 'rgba(150,226,142,.08)';
    brush.fillRect(xAt(start), yAt(high), (end - start) / duration * width, (high - low) / nyquist * height);
    brush.strokeStyle = 'rgba(150,226,142,.55)';
    brush.lineWidth = 1;
    brush.strokeRect(xAt(start), yAt(high), (end - start) / duration * width, (high - low) / nyquist * height);
  }
  if (line?.rows?.length) {
    const binHeight = line.binHz / nyquist * height;
    const cellWidth = Math.max(1, width / Math.max(1, Math.round(duration * rate / hop) + 1));
    for (const row of line.rows) {
      const x = xAt(row.time) - cellWidth / 2;
      for (const bin of row.suppressed) {
        brush.fillStyle = 'rgba(120,196,255,.22)';
        brush.fillRect(x, yAt((bin + 1) * line.binHz), cellWidth, binHeight);
      }
      if (published) for (const bin of row.yielded) {
        brush.fillStyle = 'rgba(150,226,142,.95)';
        brush.fillRect(x, yAt((bin + 1) * line.binHz), cellWidth, binHeight);
      }
    }
    brush.strokeStyle = published ? 'rgba(140,210,255,.9)' : 'rgba(140,210,255,.45)';
    brush.lineWidth = 1.2;
    brush.setLineDash(published ? [] : [4, 4]);
    brush.beginPath();
    for (const row of line.rows) brush.lineTo(xAt(row.time), yAt(row.lineHz));
    brush.stroke();
    brush.setLineDash([]);
    if (published) {
      brush.strokeStyle = 'rgba(150,226,142,.95)';
      brush.lineWidth = 1.5;
      for (const row of line.collisions) {
        brush.strokeRect(xAt(row.time) - cellWidth / 2, yAt((row.bandLast + 1) * line.binHz),
          cellWidth, (row.bandLast - row.bandFirst + 1) * binHeight);
      }
    }
  }
  if (anchors?.length) {
    const radius = Math.max(3, Math.min(7, width / 200));
    brush.fillStyle = '#bde4ff';
    brush.strokeStyle = '#0d1822';
    brush.lineWidth = 1;
    for (const anchor of anchors) {
      brush.beginPath();
      brush.arc(xAt(anchor.time), yAt(anchor.frequency), radius, 0, Math.PI * 2);
      brush.fill();
      brush.stroke();
    }
  }
}
