// A Desmos calculator state built from our expressions, without the Desmos API: the same JSON that
// Calc.getState() returns on desmos.com (recorded from Desmos v1.13 with our own expressions: every list item gets a
// type, numbers become strings, an expression without a colour gets Desmos' default blue). Its JSON text, pasted into
// the equation list on desmos.com/calculator, loads the whole graph there (Desmos recognises a pasted state).

const DEFAULT_COLOR = "#2d70b3";
const STRING_KEYS = ["fillOpacity", "lineOpacity", "lineWidth", "pointOpacity", "pointSize", "labelSize"];

/** One expression in the state's form. */
function stateItem(e) {
  const { labelOrientationKey, dpSrc, ...rest } = e; // dpSrc: page-only (which shape each piece came from)
  const o = { type: rest.type || "expression", ...rest };
  if (o.type === "expression" && o.color === undefined) o.color = DEFAULT_COLOR;
  for (const k of STRING_KEYS) if (typeof o[k] === "number") o[k] = String(o[k]);
  if (labelOrientationKey) o.labelOrientation = String(labelOrientationKey).toLowerCase();
  return o;
}

/**
 * expressions: toDesmos(...).expressions; viewport: { xmin, xmax, ymin, ymax } (the view to open at).
 * Returns the state object (JSON-serialisable).
 */
export function desmosState(expressions, viewport) {
  const seed = Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, "0")).join("");
  return {
    version: 11,
    randomSeed: seed,
    graph: { viewport: { xmin: viewport.xmin, ymin: viewport.ymin, xmax: viewport.xmax, ymax: viewport.ymax } },
    expressions: { list: expressions.map(stateItem) },
  };
}

/** The text to paste into the equation list on desmos.com/calculator (plain JSON: Desmos loads it as a graph). */
export function stateText(state) {
  return JSON.stringify(state);
}
