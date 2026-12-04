export function createEditor() {
  let revision = 0;
  let source = null;
  const results = new Map();
  return {
    setSource(id) {
      source = id;
      results.clear();
      return ++revision;
    },
    begin(slot = 'main') {
      results.delete(slot);
      return ++revision;
    },
    publish(id, version, result, slot = 'main') {
      if (!id || id !== source || version !== revision) return false;
      results.set(slot, result);
      return true;
    },
    get(slot = 'main') { return results.get(slot) ?? null; },
    slots() { return [...results.keys()]; },
  };
}
