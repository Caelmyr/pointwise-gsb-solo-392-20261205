export function readNumber(element, label) {
  const value = element.valueAsNumber;
  if (!Number.isFinite(value)) throw new Error(`${label} needs a number.`);
  return value;
}

export function rectangleSettings(read) {
  return {
    start: readNumber(read('start'), 'Start'), end: readNumber(read('end'), 'End'),
    low: readNumber(read('low'), 'Low'), high: readNumber(read('high'), 'High'),
    gain: readNumber(read('gain'), 'Remaining level') / 100,
  };
}

export function lineSettings(read) {
  const halfWidth = readNumber(read('half-width'), 'Half-width');
  const gain = readNumber(read('line-gain'), 'Remaining level') / 100;
  const anchors = [];
  for (let index = 0; index < read('anchor-list').children.length; index++) {
    const row = read('anchor-list').children[index];
    anchors.push({time: readNumber(row.querySelector('.anchor-time'), `Anchor ${index + 1} time`),
      frequency: readNumber(row.querySelector('.anchor-frequency'), `Anchor ${index + 1} frequency`)});
  }
  return {anchors, halfWidth, gain};
}

export function keepSettings(read) {
  if (!read('keep-on').checked) return null;
  return {
    start: readNumber(read('keep-start'), 'Keep start'), end: readNumber(read('keep-end'), 'Keep end'),
    low: readNumber(read('keep-low'), 'Keep low'), high: readNumber(read('keep-high'), 'Keep high'),
  };
}

export function checkSettings(read) {
  return {
    headStart: readNumber(read('check-a-start'), 'Measurement start'),
    headEnd: readNumber(read('check-a-end'), 'Measurement end'),
    tone: readNumber(read('check-tone'), 'Reference frequency'),
    tailStart: readNumber(read('check-b-start'), 'Measurement start'),
    tailEnd: readNumber(read('check-b-end'), 'Measurement end'),
  };
}
