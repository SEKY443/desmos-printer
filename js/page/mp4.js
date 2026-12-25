// A minimal MP4 writer for one H.264 video track (frames from WebCodecs' VideoEncoder with avc: { format: "avc" }):
// ftyp, then moov (movie header, one track with its sample tables) before mdat, so players can start right away.
// Plays in QuickTime, Safari, Chrome and Firefox.
//   mp4(frames, { width, height, fps, avcC }) -> Blob
//   frames, in decode order (as the encoder outputs them): [{ data: Uint8Array (length-prefixed NAL units), key, us }]
//   us = presentation timestamp in microseconds. When frames come out of display order (B-frames), a ctts table gives
//   each its display time, so players show them in the right order instead of stalling.
//   avcC: the encoder's decoderConfig.description (AVCDecoderConfigurationRecord)

const u8 = (...v) => new Uint8Array(v);
const u16 = (v) => u8((v >> 8) & 255, v & 255);
const u32 = (v) => u8((v >>> 24) & 255, (v >>> 16) & 255, (v >>> 8) & 255, v & 255);
const str = (s) => new TextEncoder().encode(s);
function cat(parts) {
  const out = new Uint8Array(parts.reduce((a, p) => a + p.length, 0));
  let at = 0;
  for (const p of parts) { out.set(p, at); at += p.length; }
  return out;
}
const box = (type, ...parts) => { const body = cat(parts); return cat([u32(8 + body.length), str(type), body]); };
const full = (type, version, flags, ...parts) => box(type, u8(version, (flags >> 16) & 255, (flags >> 8) & 255, flags & 255), ...parts);
const MATRIX = cat([u32(0x10000), u32(0), u32(0), u32(0), u32(0x10000), u32(0), u32(0), u32(0), u32(0x40000000)]);

export function mp4(frames, { width, height, fps = 30, avcC }) {
  const timescale = 90000, delta = Math.round(timescale / fps), n = frames.length, duration = n * delta;
  const moov = (mdatStart) => {
    const stsd = full("stsd", 0, 0, u32(1), box("avc1",
      u8(0, 0, 0, 0, 0, 0), u16(1),                              // reserved, data reference index
      new Uint8Array(16), u16(width), u16(height),                // pre-defined/reserved, size
      u32(0x00480000), u32(0x00480000), u32(0), u16(1),           // 72 dpi, reserved, frame count
      new Uint8Array(32), u16(0x18), u16(0xffff),                 // compressor name, depth, pre-defined
      box("avcC", avcC)));
    const stts = full("stts", 0, 0, u32(1), u32(n), u32(delta));
    // composition offsets (display time - decode time), only when some frame is out of display order
    const pts = frames.map((f, i) => (Number.isFinite(f.us) ? Math.round((f.us * timescale) / 1e6) : i * delta));
    const shift = Math.max(0, ...pts.map((p, i) => i * delta - p)); // version 0 needs offsets >= 0: delay decoding times
    const offs = pts.map((p, i) => p + shift - i * delta);
    const ctts = offs.some((o) => o !== offs[0]) ? full("ctts", 0, 0, u32(n), ...offs.flatMap((o) => [u32(1), u32(o)])) : null;
    const keys = frames.map((f, i) => (f.key ? i + 1 : 0)).filter(Boolean);
    const stss = full("stss", 0, 0, u32(keys.length), ...keys.map(u32));
    const stsc = full("stsc", 0, 0, u32(1), u32(1), u32(n), u32(1)); // one chunk holds every sample
    const stsz = full("stsz", 0, 0, u32(0), u32(n), ...frames.map((f) => u32(f.data.length)));
    const stco = full("stco", 0, 0, u32(1), u32(mdatStart));
    const stbl = ctts ? box("stbl", stsd, stts, ctts, stss, stsc, stsz, stco) : box("stbl", stsd, stts, stss, stsc, stsz, stco);
    const minf = box("minf", full("vmhd", 0, 1, u16(0), u16(0), u16(0), u16(0)),
      box("dinf", full("dref", 0, 0, u32(1), full("url ", 0, 1))), stbl);
    const mdia = box("mdia",
      full("mdhd", 0, 0, u32(0), u32(0), u32(timescale), u32(duration), u16(0x55c4), u16(0)), // language "und"
      full("hdlr", 0, 0, u32(0), str("vide"), new Uint8Array(12), str("VideoHandler\0")),
      minf);
    const tkhd = full("tkhd", 0, 3, u32(0), u32(0), u32(1), u32(0), u32(duration), new Uint8Array(8), u16(0), u16(0), u16(0), u16(0),
      MATRIX, u32(width << 16), u32(height << 16));
    const mvhd = full("mvhd", 0, 0, u32(0), u32(0), u32(timescale), u32(duration), u32(0x10000), u16(0x100), new Uint8Array(10),
      MATRIX, new Uint8Array(24), u32(2));
    return box("moov", mvhd, box("trak", tkhd, mdia));
  };
  const ftyp = box("ftyp", str("isom"), u32(0x200), str("isom"), str("iso2"), str("avc1"), str("mp41"));
  const size = moov(0).length; // the moov size does not depend on the offset value: build it once to measure
  const mdatStart = ftyp.length + size + 8;
  const payload = cat(frames.map((f) => f.data));
  return new Blob([ftyp, moov(mdatStart), u32(8 + payload.length), str("mdat"), payload], { type: "video/mp4" });
}
