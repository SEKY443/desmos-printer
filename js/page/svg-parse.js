// Parse SVG text (untrusted: model output or user upload) into the plain tree svg2desmos.js expects.
// DOMParser with image/svg+xml never runs scripts or loads resources, and XML parsing in browsers does not
// expand external entities. Only element names, attributes and direct text are copied out.

export const MAX_SVG_BYTES = 8 * 1024 * 1024;
const MAX_NODES = 200000;

export function parseSvgText(text) {
  if (typeof text !== "string" || !text.trim()) throw new Error("Empty SVG");
  if (text.length > MAX_SVG_BYTES) throw new Error("SVG is larger than 8 MB");
  if (/<!DOCTYPE[^>]*\[/i.test(text) || /<!ENTITY/i.test(text)) throw new Error("SVG with DTD entities is not supported");
  const doc = new DOMParser().parseFromString(text, "image/svg+xml");
  if (doc.getElementsByTagName("parsererror").length) throw new Error("SVG could not be parsed");
  const root = doc.documentElement;
  if (!root || root.localName !== "svg") throw new Error("Not an SVG document");
  let count = 0;
  const convert = (node) => {
    if (++count > MAX_NODES) throw new Error("SVG has too many elements");
    const attrs = {};
    for (const a of node.attributes) attrs[a.localName === "href" ? (a.prefix === "xlink" ? "xlink:href" : "href") : a.name] = a.value;
    const children = [];
    let text = "";
    for (const c of node.childNodes) {
      if (c.nodeType === 1) children.push(convert(c));
      else if (c.nodeType === 3 || c.nodeType === 4) text += c.data;
    }
    const out = { tag: node.localName, attrs, children, text };
    // back-reference to the parsed DOM element, for editing tools; not enumerable so it never leaks into output
    Object.defineProperty(out, "node", { value: node, enumerable: false });
    return out;
  };
  return convert(root);
}
