// Worker that writes incoming files straight to the phone's private storage (OPFS),
// so a large file never has to fit in memory. Sync access handles only exist in workers.
let root = null;
const open = new Map(); // id -> { access, pos }

onmessage = async e => {
  const m = e.data;
  try {
    if (m.op === 'open') {
      root = root || await navigator.storage.getDirectory();
      const handle = await root.getFileHandle(m.name, { create: true });
      const access = await handle.createSyncAccessHandle();
      let size = access.getSize();
      if (size > m.max) { access.truncate(0); size = 0; }
      open.set(m.id, { access, pos: size });
      postMessage({ id: m.id, req: 'open', size }); // size > 0 means a partial file to resume
    } else if (m.op === 'write') {
      const h = open.get(m.id);
      if (!h) return;
      h.access.write(new Uint8Array(m.buf), { at: h.pos });
      h.pos += m.buf.byteLength;
    } else if (m.op === 'close') {
      const h = open.get(m.id);
      if (h) { h.access.flush(); h.access.close(); open.delete(m.id); }
      postMessage({ id: m.id, req: 'close' });
    }
  } catch (err) {
    const h = open.get(m.id);
    if (h) { try { h.access.close(); } catch (e2) { /* already closed */ } open.delete(m.id); }
    postMessage({ id: m.id, req: m.op, error: String(err) });
  }
};
