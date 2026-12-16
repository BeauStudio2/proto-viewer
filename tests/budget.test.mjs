// node --test tests/  — made-up basis and delta only.
import { test } from "node:test";
import assert from "node:assert/strict";
import { checkBasis, price, protoColumnCY } from "../public/js/budget.js";

const cite = [{ file_name: "f.xlsx", locator: "A1", quote: "q" }];
const basis = {
  format: "proto-viewer-price-basis/0", model_root: "aaa", source: {},
  rates: [{ node: "r.cw", code: "1", line: "Wall", value: 100, unit: "USD/sf", cites: cite },
          { node: "r.dw", code: "2", line: "Dry", value: 10, unit: "USD/sf", cites: cite },
          { node: "r.pt", code: "3", line: "Paint", value: 1, unit: "USD/sf", cites: cite },
          { node: "r.cc", code: "4", line: "Conc", value: 1000, unit: "USD/cy", cites: cite }],
  storeys: [{ storey: "L01", level: "LEVEL_01", above: "LEVEL_02", edge_ft: 100, wall_len_ft: 50, col_cy_per_ft: 2, cites: cite }],
  gaps: [{ id: "g", need: "Elevators" }],
};
const lv = (n, d) => ({ path: `/Design/Model/Levels/L_LEVEL_0${n}`, from: 1000 * n, to: 1000 * n + d });

test("prices a storey height change from cited quantities and rates", () => {
  const p = price(checkBasis(basis), { summary: { levels_changed: [lv(2, 152.4), lv(3, 152.4)] } }, "aaa");
  // +0.5 ft: facade 50 sf x 100 + wall 25 sf x 11 + 1 cy x 1000
  assert.equal(Math.round(p.total), 5000 + 275 + 1000);
  assert.deepEqual(p.unpriced, []);
  assert.equal(p.sameModel, true);
});

test("a storey the basis does not cover is reported, not priced", () => {
  const p = price(basis, { summary: { levels_changed: [lv(3, 300)] } }, "bbb");
  assert.equal(p.total, 0);
  assert.equal(p.unpriced[0].level, "LEVEL_02");
  assert.equal(p.sameModel, false);
});

test("a uniform shift above changes no storey height", () => {
  const p = price(basis, { summary: { levels_changed: [lv(1, 300), lv(2, 300), lv(3, 300)] } }, "aaa");
  assert.equal(p.total, 0);
  assert.deepEqual(p.unpriced, []);
});

test("a basis without citations is refused", () => {
  assert.throws(() => checkBasis({ ...basis, rates: [{ ...basis.rates[0], cites: [] }] }));
});

test("column tie-out sums only columns", () => {
  const d = { documents: { quantities: [
    { subject: "c", property: "props:volume", from: 1, to: 2 },
    { subject: "w", property: "props:volume", from: 1, to: 5 }] } };
  const t = protoColumnCY(d, (s) => (s === "c" ? "ProtoColumn" : "ProtoWall"));
  assert.equal(t.elements, 1);
  assert.ok(Math.abs(t.cy - 1.30795) < 1e-9);
});

import { quantitySummary } from "../public/js/budget.js";
test("quantity summary sums by kind and quantity, skips unchanged", () => {
  const delta = { documents: { quantities: [
    { subject: "a", property: "props:area", unit: "m2", from: 1, to: 2 },
    { subject: "b", property: "props:area", unit: "m2", from: 3, to: 1 },
    { subject: "s", property: "props:volume", unit: "m3", from: 1, to: 1 },
    { subject: "z", property: "props:volume", unit: "m3", from: null, to: 1 }] } };
  const kind = (p) => ({ a: "ProtoWall", b: "ProtoWall", s: "ProtoSlab", z: "ProtoElement" })[p];
  const r = quantitySummary(delta, kind);
  assert.deepEqual(r.map((x) => [x.kind, x.property, x.change, x.elements]), [["ProtoElement", "volume", 1, 1], ["ProtoWall", "area", -1, 2]]);
});
