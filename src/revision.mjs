export function createEditor() {
  let revision = 0;
  let source = null;
  let output = null;
  return {
    setSource(id) { source=id; output=null; return ++revision; },
    begin() { output=null; return ++revision; },
    publish(id,version,result) {
      if (!id || id!==source || version!==revision) return false;
      output=result;
      return true;
    },
    get() { return output; },
  };
}
