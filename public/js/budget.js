// Budget difference beside a sketch. Every figure comes from a cited price basis (built from a Scriptor
// workbook, format proto-viewer-price-basis/0) or from Proto's delta; this code only multiplies and adds.
// It never supplies a rate or a quantity of its own. Storeys the basis does not cover are reported as not
// priced, and the basis's own gaps are always listed.

const MM_PER_FT = 304.8;

function levelKey(path) {
  // "/Design/Model/Levels/L_LEVEL_07" -> "LEVEL_07"
  const leaf = String(path).split("/").pop();
  return leaf.replace(/^L_/, "");
}

export function checkBasis(b) {
  if (!b || b.format !== "proto-viewer-price-basis/0") throw new Error("This file is not a viewer price basis (format proto-viewer-price-basis/0).");
  for (const r of b.rates) if (!(typeof r.value === "number" && r.cites?.length)) throw new Error(`Rate ${r.code} has no value or no citation.`);
  for (const s of b.storeys) if (!s.cites?.length) throw new Error(`Storey ${s.storey} has no citation.`);
  return b;
}

// delta.summary.levels_changed: [{path, from, to}] in mm.
export function price(basis, delta, loadedRoot, levels) {
  const shift = new Map();
  for (const l of delta?.summary?.levels_changed || []) shift.set(levelKey(l.path), (l.to - l.from));
  const rate = Object.fromEntries(basis.rates.map((r) => [r.node, r]));
  const covered = new Set(basis.storeys.map((s) => s.level));
  const lines = { "r.cw": 0, "r.dw": 0, "r.pt": 0, "r.cc": 0 };
  const qty = { facade_sf: 0, wall_sf: 0, column_cy: 0 };
  const storeys = [];
  for (const s of basis.storeys) {
    const dh = ((shift.get(s.above) || 0) - (shift.get(s.level) || 0)) / MM_PER_FT; // ft
    if (Math.abs(dh) < 1e-9) continue;
    const fac = s.edge_ft * dh, wall = s.wall_len_ft * dh, col = s.col_cy_per_ft * dh;
    qty.facade_sf += fac; qty.wall_sf += wall; qty.column_cy += col;
    lines["r.cw"] += fac * rate["r.cw"].value;
    lines["r.dw"] += wall * rate["r.dw"].value;
    lines["r.pt"] += wall * rate["r.pt"].value;
    lines["r.cc"] += col * rate["r.cc"].value;
    storeys.push({ storey: s.storey, dh_in: dh * 12, cites: s.cites });
  }
  // Storey heights that changed where the basis has no quantities: not priced, and said so.
  // Level order comes from Proto when it lists the version's levels; otherwise only LEVEL_nn names can be
  // ordered, and any other changed level is reported as "not checked".
  const unpriced = [], unchecked = [];
  let order = levels && levels.length ? levels.map(levelKey) : null;
  if (!order) {
    const names = new Set([...basis.storeys.flatMap((s) => [s.level, s.above]), ...shift.keys()]);
    order = [...names].filter((k) => /^LEVEL_\d+$/.test(k)).sort((a, b) => +a.slice(6) - +b.slice(6));
    for (const k of shift.keys()) if (!order.includes(k)) unchecked.push(k);
  }
  for (let i = 0; i + 1 < order.length; i++) {
    const dh = (shift.get(order[i + 1]) || 0) - (shift.get(order[i]) || 0);
    if (Math.abs(dh) > 1e-6 && !covered.has(order[i])) unpriced.push({ level: order[i], dh_in: dh / 25.4 });
  }
  const total = Object.values(lines).reduce((a, b) => a + b, 0);
  return {
    total, qty, storeys, unpriced, unchecked,
    lines: basis.rates.map((r) => ({ code: r.code, line: r.line, rate: r.value, unit: r.unit, how: r.how,
      amount: lines[r.node], cites: r.cites })),
    gaps: basis.gaps || [],
    sameModel: !loadedRoot || loadedRoot === basis.model_root,
  };
}

// Tie-out: Proto's own column volume change (documents.quantities, m3) next to the basis's.
export function protoColumnCY(delta, kindOf) {
  const q = delta?.documents?.quantities;
  if (!q) return null;
  let m3 = 0, n = 0;
  for (const x of q) {
    if (x.property !== "props:volume") continue;
    if (!/Column/i.test(kindOf(x.subject))) continue;
    m3 += x.to - x.from; n++;
  }
  return { cy: m3 * 1.30795, elements: n };
}

export const money = (v) => (v < 0 ? "-" : "+") + "$" + Math.abs(Math.round(v)).toLocaleString("en-US");

// Proto's measured quantity changes for a sketch, summed by element kind and quantity (no price: repricing
// is Scriptor's). Each line keeps the elements it came from so the export cites them.
export function quantitySummary(delta, kindOf) {
  const q = delta?.documents?.quantities;
  if (!q) return null;
  const by = new Map();
  for (const x of q) {
    const d = (x.to ?? 0) - (x.from ?? 0);
    if (!d) continue;
    const kind = kindOf(x.subject) || "unknown";
    const k = `${kind}|${x.property}`;
    const r = by.get(k) || { kind, property: x.property.replace("props:", ""), unit: x.unit, change: 0, elements: 0 };
    r.change += d; r.elements++; by.set(k, r);
  }
  return [...by.values()].sort((a, b) => a.kind.localeCompare(b.kind) || a.property.localeCompare(b.property));
}
