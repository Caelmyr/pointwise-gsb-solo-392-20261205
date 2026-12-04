export function createEditor() {
  let revision = 0;
  let source = null;
  let output = null;
  return {
    setSource(id) { source=id; output=null; return ++revision; },
    begin() { output=null; return ++revision; },
    // Each accepted render replaces the whole snapshot, so stale drafts from
    // an older region, shift, fade or source can never survive as "current".
    publish(id,version,snapshot) {
      if (!id || id!==source || version!==revision) return false;
      output=snapshot;
      return true;
    },
    get() { return output; },
  };
}
