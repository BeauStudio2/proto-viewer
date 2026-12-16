import test from "node:test";
import assert from "node:assert/strict";
import { parseLength, ftin } from "../public/js/units.js";

const near = (a, b) => assert.ok(Math.abs(a - b) < 1e-6, `${a} != ${b}`);

test("absolute lengths", () => {
  near(parseLength(`12'-6"`).mm, 3810);
  near(parseLength(`12' 6"`).mm, 3810);
  near(parseLength(`12'`).mm, 3657.6);
  near(parseLength(`6"`).mm, 152.4);
  near(parseLength(`6 1/2"`).mm, 165.1);
  near(parseLength("14 in").mm, 355.6);
  near(parseLength("2 ft").mm, 609.6);
  near(parseLength("150 mm").mm, 150);
  near(parseLength("0.3 m").mm, 300);
  near(parseLength("8").mm, 203.2);
  assert.equal(parseLength("8").relative, false);
});

test("changes and rubbish", () => {
  const r = parseLength("+2 in");
  assert.equal(r.relative, true); near(r.mm, 50.8);
  near(parseLength(`-1'-0"`).mm, -304.8);
  assert.equal(parseLength("abc"), null);
  assert.equal(parseLength(""), null);
});

test("ft-in display", () => {
  assert.equal(ftin(3810), `12'-6"`);
  assert.equal(ftin(304.79), `1'-0"`);
});
