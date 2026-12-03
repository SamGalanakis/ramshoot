// Compute v2 owns its state. Copy a result only inside its begin/run/release
// lifetime. The descriptor supplies entry IDs across compiler revisions.
async function engine(path) {
  const response = await fetch(path);
  if (!response.ok) throw Error('Wasm download failed');
  const { module, instance } = await WebAssembly.instantiateStreaming(response, {});
  const desc = JSON.parse(
    new TextDecoder().decode(WebAssembly.Module.customSections(module, 'hirsel.compute.v2')[0]),
  ).descriptor;
  const ids = new Map(desc.entries.map((row) => [row.path.at(-1), row.id]));
  const e = instance.exports,
    control = new Uint32Array(e.memory.buffer, e.hc_control(), 10);
  function call(name, values = [], integers = []) {
    const raw = values instanceof Uint8Array;
    const length = raw ? values.length : values.length * 4;
    let status = e.hc_begin(ids.get(name), length, 120000000n, 24000000000n, 0n, 0n);
    if (status) throw Error(name + ' begin ' + status);
    try {
      const input = new DataView(e.memory.buffer, control[2], length);
      if (raw) new Uint8Array(e.memory.buffer, control[2], length).set(values);
      else
        values.forEach((v, i) =>
          integers.includes(i) ? input.setUint32(i * 4, v, true) : input.setFloat32(i * 4, v, true),
        );
      status = e.hc_run();
      if (status) throw Error(name + ' failed ' + status + ' / ' + control[6]);
      return new Uint8Array(e.memory.buffer, control[4], control[5]).slice();
    } finally {
      e.hc_release();
    }
  }
  return { call, close: () => e.hc_close() };
}
