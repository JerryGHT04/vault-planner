// A small streaming ZIP writer (deflate) that builds a Blob, so a large 3MF never sits in memory uncompressed.
const CRC = new Uint32Array(256);
for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; CRC[n] = c >>> 0; }
const enc = new TextEncoder();

export function zipWriter() {
  const files = [], body = [];
  let offset = 0;

  /* compresses through zlib framing (supported everywhere) and strips its 2-byte head and 4-byte tail */
  async function add(name, produce) {
    const cs = new CompressionStream('deflate');
    const writer = cs.writable.getWriter();
    const chunks = [];
    let pending = [], pendingBytes = 0, skip = 2, tail = new Uint8Array(0), csize = 0, crc = 0xffffffff, usize = 0;
    const keep = (u8) => {
      pending.push(u8); pendingBytes += u8.length; csize += u8.length;
      if (pendingBytes > 8e6) { chunks.push(new Blob(pending)); pending = []; pendingBytes = 0; }   // Blobs can live on disk
    };
    const reading = (async () => {
      const reader = cs.readable.getReader();
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        let u8 = value;
        if (skip) { const s = Math.min(skip, u8.length); u8 = u8.subarray(s); skip -= s; }
        const joined = new Uint8Array(tail.length + u8.length);
        joined.set(tail); joined.set(u8, tail.length);
        const cut = Math.max(0, joined.length - 4);
        if (cut) keep(joined.subarray(0, cut));
        tail = joined.slice(cut);
      }
    })();
    await produce(async (text) => {
      const u8 = typeof text === 'string' ? enc.encode(text) : text;
      for (let i = 0; i < u8.length; i++) crc = CRC[(crc ^ u8[i]) & 255] ^ (crc >>> 8);
      usize += u8.length;
      await writer.ready;
      writer.write(u8);
    });
    await writer.close();
    await reading;
    if (pending.length) chunks.push(new Blob(pending));
    if (usize > 0xffffffff || offset + csize > 0xffffffff) throw new Error('3MF larger than 4 GB');
    const nm = enc.encode(name), head = new DataView(new ArrayBuffer(30));
    const f = { nm, crc: (crc ^ 0xffffffff) >>> 0, csize, usize, offset };
    [[0, 0x04034b50, 4], [4, 20, 2], [6, 0x800, 2], [8, 8, 2], [12, 0x21, 2], [14, f.crc, 4], [18, csize, 4], [22, usize, 4], [26, nm.length, 2]]
      .forEach(([at, v, n]) => (n === 4 ? head.setUint32(at, v, true) : head.setUint16(at, v, true)));
    body.push(head.buffer, nm, ...chunks);
    offset += 30 + nm.length + csize;
    files.push(f);
  }

  function finish(type) {
    const central = [];
    let size = 0;
    for (const f of files) {
      const h = new DataView(new ArrayBuffer(46));
      [[0, 0x02014b50, 4], [4, 20, 2], [6, 20, 2], [8, 0x800, 2], [10, 8, 2], [14, 0x21, 2], [16, f.crc, 4], [20, f.csize, 4], [24, f.usize, 4], [28, f.nm.length, 2], [42, f.offset, 4]]
        .forEach(([at, v, n]) => (n === 4 ? h.setUint32(at, v, true) : h.setUint16(at, v, true)));
      central.push(h.buffer, f.nm);
      size += 46 + f.nm.length;
    }
    const end = new DataView(new ArrayBuffer(22));
    end.setUint32(0, 0x06054b50, true); end.setUint16(8, files.length, true); end.setUint16(10, files.length, true);
    end.setUint32(12, size, true); end.setUint32(16, offset, true);
    return new Blob([...body, ...central, end.buffer], { type });
  }
  return { add, finish };
}
