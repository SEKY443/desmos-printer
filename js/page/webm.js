// A minimal WebM (Matroska) writer for one video track of encoded frames: EBML header, Segment with Info (timecode
// scale 1 ms, duration), Tracks (one video track) and one Cluster per keyframe holding SimpleBlocks. Enough for
// browsers to play and seek a short clip; no cues (players seek by scanning clusters).
//   webm(frames, { width, height, codecId, fps }) -> Blob   frames: [{ data: Uint8Array, key: bool, ms: number }]

/** EBML element: id bytes + size (8-byte vint) + payload. */
function el(id, payload) {
  const body = payload instanceof Uint8Array ? payload : concat(payload);
  const size = new Uint8Array(8);
  let n = body.length;
  size[0] = 0x01; // 8-byte length marker
  for (let i = 7; i >= 1; i--) { size[i] = n & 0xff; n = Math.floor(n / 256); }
  return concat([new Uint8Array(id), size, body]);
}
function concat(parts) {
  const len = parts.reduce((a, p) => a + p.length, 0), out = new Uint8Array(len);
  let at = 0;
  for (const p of parts) { out.set(p, at); at += p.length; }
  return out;
}
const uint = (v, bytes = 4) => { const b = new Uint8Array(bytes); for (let i = bytes - 1; i >= 0; i--) { b[i] = v & 0xff; v = Math.floor(v / 256); } return b; };
const f64 = (v) => { const b = new Uint8Array(8); new DataView(b.buffer).setFloat64(0, v); return b; };
const str = (s) => new TextEncoder().encode(s);

export function webm(frames, { width, height, codecId = "V_VP9", fps = 30 }) {
  const durationMs = frames.length ? frames[frames.length - 1].ms + 1000 / fps : 0;
  const header = el([0x1a, 0x45, 0xdf, 0xa3], [
    el([0x42, 0x86], uint(1, 1)), el([0x42, 0xf7], uint(1, 1)), el([0x42, 0xf2], uint(4, 1)), el([0x42, 0xf3], uint(8, 1)),
    el([0x42, 0x82], str("webm")), el([0x42, 0x87], uint(4, 1)), el([0x42, 0x85], uint(2, 1)),
  ]);
  const info = el([0x15, 0x49, 0xa9, 0x66], [
    el([0x2a, 0xd7, 0xb1], uint(1000000)), // timecode scale: 1 ms
    el([0x4d, 0x80], str("desmos-printer")), el([0x57, 0x41], str("desmos-printer")),
    el([0x44, 0x89], f64(durationMs)),
  ]);
  const tracks = el([0x16, 0x54, 0xae, 0x6b], [
    el([0xae], [
      el([0xd7], uint(1, 1)), el([0x73, 0xc5], uint(1, 1)), el([0x83], uint(1, 1)), // track 1, uid 1, video
      el([0x86], str(codecId)),
      el([0xe0], [el([0xb0], uint(width, 2)), el([0xba], uint(height, 2))]),
    ]),
  ]);
  // one cluster per keyframe; block timecodes are relative to the cluster (signed 16-bit ms)
  const clusters = [];
  let cur = null;
  for (const f of frames) {
    if (f.key || !cur || f.ms - cur.t > 30000) { cur = { t: Math.round(f.ms), blocks: [] }; clusters.push(cur); }
    const rel = Math.round(f.ms) - cur.t;
    const head = new Uint8Array([0x81, (rel >> 8) & 0xff, rel & 0xff, f.key ? 0x80 : 0x00]); // track 1 (vint), timecode, flags
    cur.blocks.push(el([0xa3], concat([head, f.data])));
  }
  const body = [info, tracks, ...clusters.map((c) => el([0x1f, 0x43, 0xb6, 0x75], [el([0xe7], uint(c.t)), ...c.blocks]))];
  return new Blob([header, el([0x18, 0x53, 0x80, 0x67], body)], { type: "video/webm" });
}
