// Lengths as people type them. A value the person types is theirs; this only reads it.
// Accepts 12'-6", 12' 6", 12', 6", 6 1/2", 14 in, 2 ft, 150 mm, 0.3 m, 30 cm. A bare number is inches.
// A leading + or - makes it a change to the current value instead of a new value.

const UNIT_MM = { mm: 1, cm: 10, m: 1000, in: 25.4, '"': 25.4, ft: 304.8, "'": 304.8 };

function num(s) {
  s = s.trim();
  const frac = s.match(/^(\d+(?:\.\d+)?)?\s*(?:(\d+)\/(\d+))?$/);
  if (!frac || (!frac[1] && !frac[2])) return null;
  return (frac[1] ? parseFloat(frac[1]) : 0) + (frac[2] ? +frac[2] / +frac[3] : 0);
}

export function parseLength(text) {
  let s = String(text ?? "").trim().toLowerCase().replace(/[’′]/g, "'").replace(/[”″]/g, '"');
  if (!s) return null;
  let relative = false, sign = 1;
  if (/^[+-]/.test(s)) { relative = true; sign = s[0] === "-" ? -1 : 1; s = s.slice(1).trim(); }
  let mm = null;
  const ftin = s.match(/^(\d+(?:\.\d+)?)\s*(?:'|ft)\s*-?\s*(?:([\d./ ]+)\s*(?:"|in)?)?$/);
  if (ftin) {
    const inches = ftin[2] ? num(ftin[2]) : 0;
    if (inches !== null) mm = parseFloat(ftin[1]) * 304.8 + inches * 25.4;
  }
  if (mm === null) {
    const m = s.match(/^([\d./ ]+?)\s*(mm|cm|m|in|"|ft|')?$/);
    if (m) {
      const n = num(m[1]);
      if (n !== null) mm = n * UNIT_MM[m[2] || "in"];
    }
  }
  if (mm === null || !isFinite(mm)) return null;
  return { mm: sign * mm, relative };
}

export function ftin(mm) {
  const inches = mm / 25.4, sign = inches < 0 ? "-" : "";
  const a = Math.abs(inches);
  let ft = Math.floor(a / 12), inch = Math.round((a - ft * 12) * 8) / 8;
  if (inch >= 12) { ft += 1; inch -= 12; }
  return `${sign}${ft}'-${inch}"`;
}
