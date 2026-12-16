// Groups elements into trades for isolation. Keys are generic Revit category names (and Proto kinds as a
// fallback when Proto sends no category); nothing about any building or client is written here.
export const TRADES = ["Architecture", "Structure", "Mechanical (HVAC)", "Plumbing", "Electrical", "Fire protection"];

const BY_CATEGORY = {
  "Structure": ["structural columns", "structural framing", "structural foundations", "structural connections",
    "structural rebar", "structural stiffeners", "structural trusses", "structural beam systems", "column", "beam",
    "foundation"],
  "Mechanical (HVAC)": ["mechanical equipment", "ducts", "duct fittings", "duct accessories", "duct insulations",
    "duct linings", "flex ducts", "air terminals", "hvac zones", "mechanical control devices"],
  "Plumbing": ["plumbing fixtures", "plumbing equipment", "pipes", "pipe fittings", "pipe accessories",
    "pipe insulations", "flex pipes"],
  "Electrical": ["lighting fixtures", "lighting devices", "electrical fixtures", "electrical equipment",
    "fire alarm devices", "communication devices", "data devices", "security devices", "nurse call devices",
    "telephone devices", "conduits", "conduit fittings", "cable trays", "cable tray fittings", "wires"],
  "Fire protection": ["sprinklers", "fire protection"],
};
const KIND = { ProtoColumn: "Structure", ProtoBeam: "Structure", ProtoFooting: "Structure" };

const LOOKUP = new Map();
for (const [trade, cats] of Object.entries(BY_CATEGORY)) for (const c of cats) LOOKUP.set(c, trade);

// Proto's category for an element (glTF extras), else a name from its kind.
export function categoryOf(ud) {
  const c = ud?.["proto:category"];
  if (c) return String(c);
  return String(ud?.["proto:kind"] || "Other").replace(/^Proto/, "");
}

export function tradeOf(ud) {
  const c = ud?.["proto:category"];
  if (c) {
    const t = LOOKUP.get(String(c).toLowerCase());
    if (t) return t;
  }
  return KIND[ud?.["proto:kind"]] || "Architecture";
}
