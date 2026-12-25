// Share links: the SVG text, gzipped, in the URL fragment (base64url).
const b64url = (bytes) => {
  let s = "";
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
};
const unb64url = (s) => {
  const bin = atob(s.replace(/-/g, "+").replace(/_/g, "/"));
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
};
async function pipe(bytes, stream) {
  return new Uint8Array(await new Response(new Blob([bytes]).stream().pipeThrough(stream)).arrayBuffer());
}
export async function encodeShare(svgText) {
  return b64url(await pipe(new TextEncoder().encode(svgText), new CompressionStream("gzip")));
}
export async function decodeShare(token, maxBytes = 8 * 1024 * 1024) {
  if (!/^[A-Za-z0-9_-]+$/.test(token)) throw new Error("Bad share link");
  // read incrementally so a small link cannot inflate into an unbounded buffer
  const reader = new Blob([unb64url(token)]).stream().pipeThrough(new DecompressionStream("gzip")).getReader();
  const parts = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.length;
    if (total > maxBytes) { await reader.cancel(); throw new Error("Shared SVG is too large"); }
    parts.push(value);
  }
  const bytes = new Uint8Array(total);
  let o = 0;
  for (const p of parts) { bytes.set(p, o); o += p.length; }
  return new TextDecoder().decode(bytes);
}
