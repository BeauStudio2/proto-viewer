import * as auth from "./auth.js";
import { Proto } from "./proto.js";
import { ModelView } from "./scene.js";
import { checkBasis, money, price, protoColumnCY, quantitySummary } from "./budget.js";
import { TRADES } from "./trades.js";
import { parseLength, ftin } from "./units.js";

const $ = (id) => document.getElementById(id);
const BASIS_KEY = "proto-viewer.basis";
const st = { cfg: null, proto: null, project: "", storeRef: "", root: "", params: [], levels: [], picked: new Set(),
  delta: null, seq: 0, basis: null, versions: [],
  floor: "", hidden: new Set(), views: null, pickedFloor: "", changes: [], sel: [], attrCache: new Map(), attrsUnsupported: false };
const CUT_MM = 1219.2; // 4 ft: the usual plan cut height

function esc(s) {
  return String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}

function busy(text) {
  $("busy").hidden = !text;
  $("busyText").textContent = text || "";
}

function showError(e) {
  const box = $("error");
  if (!e) { box.hidden = true; return; }
  box.textContent = e.message || String(e);
  box.hidden = false;
  if (e.status === 401) { auth.expire(); renderWho(); }
}

function renderWho() {
  const s = auth.current();
  const ended = auth.ended(), soon = auth.expiringSoon();
  $("who").textContent = s ? `Signed in as ${auth.who()}${soon ? " (session ends soon)" : ""}` : ended ? "Signature session ended" : "Not signed in";
  $("stay").hidden = !(soon || ended);
  $("stay").textContent = ended ? "Continue (keeps your work)" : "Stay signed in";
  $("signIn").hidden = !!s || ended;
  $("signOut").hidden = !s;
  $("load").disabled = !s || !st.storeRef;
}

async function loadVersions() {
  st.project = $("project").value.trim();
  $("projectTitle").textContent = st.project ? `· ${st.project}` : "";
  if (!auth.current() || !st.project) return;
  try {
    const v = await st.proto.versions(st.project);
    st.versions = v;
    const sel = $("version");
    sel.innerHTML = v.map((x, i) => `<option value="${esc(x.store_ref)}">${i === v.length - 1 ? "Latest: " : ""}${esc(versionLabel(x))}</option>`).join("");
    // Default: the version this person loaded last here; else the deploy's DEFAULT_ROOT_HASH; else the largest source (not generated) version
    // when Proto says which is which; else the last listed.
    const kept = localStorage.getItem(VERSION_KEY + st.project);
    // Built elements count, not placeholder boxes: a trade model of boxes is an overlay, not the design to edit.
    const built = (x) => x.elements - (x.placeholders || 0);
    const sources = v.filter((x) => x.origin !== "generated" && typeof x.elements === "number" && built(x) > 0).sort((a, b) => built(b) - built(a));
    const set = st.cfg.defaultRoot && v.find((x) => x.root_hash === st.cfg.defaultRoot);
    if (v.length) sel.value = v.some((x) => x.store_ref === kept) ? kept : (set || sources[0] || v[v.length - 1]).store_ref;
    st.storeRef = sel.value;
    $("loadInfo").textContent = v.length ? `${v.length} stored version${v.length > 1 ? "s" : ""}` : "Proto has no stored version of this project yet.";
    showError(null);
  } catch (e) { showError(e); }
  renderWho();
}

function versionLabel(x) {
  const name = x.name || x.title || (x.package_uri ? x.package_uri.replace(/\/$/, "").split("/").slice(-2).join("/") : "");
  const n = typeof x.elements === "number" ? ` · ${x.elements.toLocaleString()} el` : "";
  return `${name ? name + " · " : ""}${x.package_id ? x.package_id + " · " : ""}${x.root_hash.slice(0, 12)}${n}`;
}

function renderOverlays() {
  const sel = $("overlayPick");
  if (!sel) return;
  const shown = new Set(view.overlays ? view.overlays.keys() : []);
  const others = (st.versions || []).filter((x) => x.store_ref !== st.storeRef);
  sel.innerHTML = others.length ? others.map((x) => `<option value="${esc(x.store_ref)}">${esc(versionLabel(x))}</option>`).join("")
    : `<option value="">No other stored version</option>`;
  $("overlayAdd").disabled = !others.length || !view.root;
  $("overlayList").innerHTML = [...shown].map((l) => `<div class="crow"><span>${esc(l)}</span><button class="small" data-rm="${esc(l)}">✕</button></div>`).join("");
  $("overlayList").querySelectorAll("button[data-rm]").forEach((b) => { b.onclick = () => { view.removeOverlay(b.dataset.rm); renderOverlays(); renderTrades(); }; });
}

async function addOverlay() {
  const ref = $("overlayPick").value;
  const x = (st.versions || []).find((v) => v.store_ref === ref);
  if (!x) return;
  busy("Loading the trade model from Proto…");
  try {
    const buf = await st.proto.model(st.project, ref);
    const r = await view.addOverlay(buf, versionLabel(x));
    applyFloor();
    showError(null);
    $("overlayInfo").textContent = `${r.elements.toLocaleString()} elements added (view only).`;
  } catch (e) { showError(e); }
  busy("");
  renderOverlays(); renderTrades();
}

async function loadModel() {
  st.storeRef = $("version").value;
  try { localStorage.setItem(VERSION_KEY + st.project, st.storeRef); } catch (_) { /* private mode */ }
  st.root = (st.versions.find((v) => v.store_ref === st.storeRef) || {}).root_hash || "";
  busy("Loading the model from Proto…");
  showError(null);
  try {
    const t0 = performance.now();
    const [buf, p, vw] = await Promise.all([st.proto.model(st.project, st.storeRef),
      st.proto.parameters(st.project, st.storeRef), st.proto.views(st.project, st.storeRef).catch(() => null)]);
    st.views = vw;
    busy("Drawing…");
    const info = await view.load(buf);
    if (info.untagged) {
      const ex = await st.proto.elements(st.project, st.storeRef).catch(() => null);
      if (ex) view.retag(ex.elements || ex);
    }
    st.delta = null; st.changes = []; st.sel = []; st.undo = []; st.attrCache = new Map(); st.attrsUnsupported = false;
    st.params = (p?.parameters || []).filter((x) => x.target);
    st.levels = p?.levels || [];
    $("belowCount").textContent = info.below ? `(${info.below.toLocaleString()} hidden)` : "(none)";
    $("below").disabled = !info.below;
    renderParams(); renderFloors(); renderTrades(); renderChanges(); renderOverlays();
    $("loadInfo").textContent = `${info.elements.toLocaleString()} elements · ${(buf.byteLength / 1e6).toFixed(1)} MB · ${((performance.now() - t0) / 1000).toFixed(1)} s`;
    renderBudget(); renderDocs(); renderSelection();
  } catch (e) { showError(e); }
  busy("");
}

function shown(mm, unit) {
  return unit === "mm" || !unit ? ftin(mm) : `${mm} ${unit}`;
}

// What a sketch said each edit changed (from -> to), by target.
function editRecord(target) {
  return (st.delta?.edits || []).find((e) => e.target === target);
}

function renderParams() {
  const box = $("params");
  if (!st.params.length) {
    box.innerHTML = `<span class="muted">Proto did not list this version's design values. Select elements, or use "Edit the change list by hand".</span>`;
    return;
  }
  box.innerHTML = st.params.map((p, i) => {
    const ch = st.changes.some((c) => c.edits.some((e) => e.target === p.target)), r = editRecord(p.target);
    return `<div class="prow${ch ? " changed" : ""}" title="${esc(p.target)}"><span>${esc(p.name)}</span>
      <span class="v">${shown(p.value, p.unit)}${r ? ` → <b>${shown(r.to, p.unit)}</b>` : ""}</span>
      <input data-i="${i}" placeholder="new" size="7"></div>`;
  }).join("");
  box.querySelectorAll("input").forEach((el) => el.addEventListener("keydown", (ev) => {
    if (ev.key !== "Enter") return;
    const p = st.params[+el.dataset.i];
    const e = typedEdit(p.target, `param.${p.name}`, el.value, p.unit, p.name);
    if (e) addEdits([e]);
  }));
}

// A typed value becomes an edit: a new value is the person's number; "+2 in" is a rule they state.
function typedEdit(target, ref, text, unit, label) {
  const v = parseLength(text);
  if (!v) { showError(new Error(`"${text}" is not a length. Try 9'-10", 3000 mm or +2 in.`)); return null; }
  if (unit && unit !== "mm") { showError(new Error(`${label} is in ${unit}; type it by hand in the change list.`)); return null; }
  showError(null);
  if (!v.relative) return { target, value: Math.round(v.mm * 1000) / 1000, basis: "person", _label: `${label} = ${ftin(v.mm)}` };
  const sign = v.mm < 0 ? "-" : "+";
  return { target, value: `${ref} ${sign} ${Math.abs(Math.round(v.mm * 1000) / 1000)} mm`, basis: "rule",
    _label: `${label} ${sign} ${ftin(Math.abs(v.mm))}` };
}

// A change is one thing the person did (one typed value, maybe on many elements). A later change to the
// same thing replaces it. If Proto refuses, the list goes back to what it was.
async function addEdits(edits, label, extra = {}) {
  const key = extra.key || edits.map((e) => e.target).sort().join("|");
  const before = st.changes.slice();
  st.changes = st.changes.filter((c) => c.key !== key);
  st.changes.push({ key, label: label || edits[0]._label || edits[0].target, edits, ...extra });
  st.undo = (st.undo || []).concat([before]);
  const ok = await sketch(st.changes);
  if (!ok) { st.changes = before; st.undo.pop(); await sketch(st.changes, true); }
  renderChanges();
}

function renderChanges() {
  const box = $("changes");
  $("undo").disabled = !(st.undo || []).length;
  $("clearChanges").disabled = !st.changes.length;
  if (!st.changes.length) {
    box.className = "small muted";
    box.textContent = "No changes yet. Edit a design value, a floor height, or select elements and edit them.";
  } else {
    box.className = "small";
    box.innerHTML = st.changes.map((c, i) => {
      let r = c.edits.length === 1 ? editRecord(c.edits[0].target) : null;
      if (r && (typeof r.from !== "number" || typeof r.to !== "number")) r = null;
      return `<div class="crow"><span>${esc(c.label)}${r ? ` <span class="muted">(${shown(r.from)} → ${shown(r.to)})</span>` : ""}</span>
        <button data-i="${i}" class="small x" title="Remove this change">✕</button></div>`;
    }).join("");
    box.querySelectorAll("button").forEach((b) => b.onclick = async () => {
      st.undo = (st.undo || []).concat([st.changes.slice()]);
      st.changes.splice(+b.dataset.i, 1);
      await sketch(st.changes);
      renderChanges();
    });
  }
  renderParams();
}

// What followed a wall move (Proto says why for each) and what it would not move.
function followNote(d) {
  const why = new Map();
  for (const o of d.ops || []) if (o.because) { const k = String(o.because).replace(/ (to|along|as|by|with) .*$/, ""); why.set(k, (why.get(k) || 0) + 1); }
  const c = d.conflicts || [];
  return `${why.size ? `<div>Followed: ${[...why.entries()].map(([k, n]) => `${n} ${esc(k)}`).join("; ")}.</div>` : ""}
    ${c.length ? `<div class="warn">${c.length} not moved (${esc([...new Set(c.map((x) => x.reason.replace(/ of .*$/, "")))].join("; "))}). <button id="selConflicts" class="small">Select them</button></div>` : ""}`;
}

function protoEdits(list) {
  // Only Proto's edit fields go out (line, floors and follow shape a wall move; see Proto docs/VIEWER.md).
  return list.flatMap((c) => c.edits).map(({ target, value, basis, line, floors, follow }) =>
    Object.fromEntries(Object.entries({ target, value, basis, line, floors, follow }).filter(([, v]) => v !== undefined)));
}

async function sketch(list, quiet = false) {
  if (!st.storeRef || !view.root) return false;
  const edits = protoEdits(list);
  const my = ++st.seq;
  $("edits").value = JSON.stringify(edits, null, 1);
  if (!edits.length) {
    view.reset(); st.delta = null; applyFloor();
    $("sketchInfo").textContent = ""; $("keep").hidden = true;
    renderBudget(); renderDocs(); view.select(st.sel);
    return true;
  }
  busy("Proto is rebuilding what changes…");
  if (!quiet) showError(null);
  const t0 = performance.now();
  try {
    const d = await st.proto.sketch(st.project, st.storeRef, edits, $("docs").checked);
    if (my !== st.seq) return true; // a newer change was asked for meanwhile
    const r = await view.apply(d);
    st.delta = d;
    applyFloor();
    const s = d.summary || {};
    const secs = ((performance.now() - t0) / 1000).toFixed(1);
    $("sketchInfo").innerHTML = `${(s.touched || 0).toLocaleString()} elements changed: ${(s.moved || 0).toLocaleString()} moved, ${(s.replaced || 0).toLocaleString()} reshaped, ${s.added || 0} added, ${s.removed || 0} removed.
      ${(s.levels_changed || []).length} levels move. <span class="muted">${secs} s round trip</span>
      ${r.missing.length ? `<div class="warn">${r.missing.length} changed elements had no shape in the reply.</div>` : ""}
      ${followNote(d)}
      ${d.note ? `<div class="muted">${esc(d.note)}</div>` : ""}`;
    if ($("selConflicts")) $("selConflicts").onclick = () => { st.sel = (d.conflicts || []).map((c) => c.element); view.select(st.sel); renderSelection(); };
    $("keep").hidden = false;
    $("keepEdits").value = JSON.stringify(edits, null, 1);
    renderBudget(); renderDocs(); view.select(st.sel); renderSelection();
    if (my === st.seq) busy("");
    return true;
  } catch (e) {
    if (my === st.seq) { showError(e); busy(""); }
    return false;
  }
}

function citeHtml(cites) {
  return (cites || []).map((c) => {
    const link = c.link && /^https:\/\//.test(c.link) ? ` <a href="${esc(c.link)}" target="_blank" rel="noopener noreferrer">open</a>` : "";
    return `<div><b>${esc(c.file_name)}</b>, ${esc(c.locator)}${link}<div class="quote">${esc(c.quote)}</div></div>`;
  }).join("");
}

// Edits that move or reshape elements (not storey heights or parameters): the floor-height price basis
// does not cover them. The viewer shows Proto's measured quantity changes and hands them to Scriptor.
function byElements(edits) {
  return edits.some((e) => !/^param\./.test(e.target) && !/\.elevation$/.test(e.target));
}

function renderBudget() {
  const box = $("budget");
  if (!st.basis) { box.className = "small muted"; box.innerHTML = "Load a price basis to see what a change costs."; return; }
  const b = st.basis;
  const head = `<div class="muted">Basis: ${esc(b.source.app)} ${esc(b.source.doc_id)} v${esc(b.source.version)} (${esc(b.source.state)}).</div>`;
  if (!st.delta) {
    box.className = "small";
    box.innerHTML = head + `<p class="muted">Sketch a change to price it.</p>`;
    return;
  }
  if (byElements(protoEdits(st.changes))) { renderElementBudget(head); return; }
  const p = price(b, st.delta, st.root, st.levels.map((l) => l.path));
  box.className = "small";
  const rows = p.lines.map((l) => `<tr><td>${esc(l.code)} ${esc(l.line)}<details class="cite"><summary>$${l.rate.toFixed(2)} ${esc(l.unit.replace("USD/", "per "))}</summary>
      <div class="muted">${esc(l.how)}</div>${citeHtml(l.cites)}</details></td><td class="n">${money(l.amount)}</td></tr>`).join("");
  const tie = protoColumnCY(st.delta, (s) => view.kindOf(s));
  box.innerHTML = head + `<div class="total">${money(p.total)}</div>
    <div class="muted">Priced lines only. Facade ${p.qty.facade_sf.toFixed(0)} sf, wall face ${p.qty.wall_sf.toFixed(0)} sf, column concrete ${p.qty.column_cy.toFixed(1)} cy.</div>
    <table class="lines">${rows}</table>
    ${p.storeys.length ? `<details class="cite"><summary>${p.storeys.length} storeys priced (quantities cited)</summary>${p.storeys.map((s) => `<div><b>${esc(s.storey)}</b> ${s.dh_in >= 0 ? "+" : ""}${s.dh_in.toFixed(2)} in${citeHtml(s.cites)}</div>`).join("")}</details>` : ""}
    ${!p.sameModel ? `<p class="warn">The basis quantities were measured on model ${esc(b.model_root.slice(0, 12))}; this version is ${esc(st.root.slice(0, 12))}. Treat the figure as indicative.</p>` : ""}
    ${p.unpriced.length ? `<p class="warn">Not priced (no quantities in the basis): ${p.unpriced.map((u) => `${esc(u.level)} ${u.dh_in >= 0 ? "+" : ""}${u.dh_in.toFixed(1)} in`).join(", ")}.</p>` : ""}
    ${p.unchecked.length ? `<p class="warn">Not checked: ${p.unchecked.map(esc).join(", ")} moved, and Proto did not list level order.</p>` : ""}
    ${tie ? `<p class="muted">Tie-out: Proto's own column volume change is ${tie.cy >= 0 ? "+" : ""}${tie.cy.toFixed(1)} cy over ${tie.elements} columns.</p>` : ""}
    <p><b>Not in this figure</b> (open gaps in the basis): ${(p.gaps || []).map((g) => esc(g.need)).join("; ")}.</p>
    <p class="muted">${esc(b.source.note)}</p>`;
}

function renderElementBudget(head) {
  const box = $("budget");
  box.className = "small";
  if (!st.delta.documents) {
    box.innerHTML = head + `<p class="warn">This change moves or reshapes elements, which the floor-height price basis does not cover. Turn on "Also check drawings, schedules and quantities" so Proto measures what changes.</p>`;
    return;
  }
  const q = quantitySummary(st.delta, (p) => view.kindOf(p)) || [];
  const rows = q.map((r) => `<tr><td>${esc(r.kind.replace(/^Proto/, ""))} ${esc(r.property)} <span class="muted">(${r.elements.toLocaleString()} elements)</span></td>
    <td class="n">${r.change >= 0 ? "+" : ""}${r.change.toFixed(1)} ${esc(r.unit)}</td></tr>`).join("");
  box.innerHTML = head + `<p><b>Not priced here.</b> Moves are repriced by Scriptor from Proto's measured quantity changes, cited element by element.</p>
    ${rows ? `<table class="lines">${rows}</table>` : `<p class="muted">No quantity changed.</p>`}
    <div class="row"><button id="forScriptor" class="small" ${rows ? "" : "disabled"}>Download the quantity changes</button></div>
    <p class="muted">Scriptor reprices a change once it is saved in Proto and its measured quantities reach Mnemonic (in progress). The file is the same data, for checking.</p>`;
  if (rows) $("forScriptor").onclick = downloadForScriptor;
}

function downloadForScriptor() {
  const d = st.delta;
  const out = { format: "proto-sketch-quantities/0", project: st.project, store_ref: st.storeRef,
    base_root_hash: d.base_root_hash, edits: protoEdits(st.changes), changes: st.changes.map((c) => c.label),
    quantities: d.documents.quantities.map((x) => {
      const u = view.userData(x.subject) || {};
      const op = (d.ops || []).find((o) => o.element === x.subject);
      return { ...x, kind: u["proto:kind"] || null, category: u["proto:category"] || null, level: u["proto:level"] || null,
        because: op?.because || null };
    }), ops: d.ops || [], conflicts: d.conflicts || [], note: d.note,
    source: "Proto /v1/sketch (documents=true); quantities measured by Proto from the sketched geometry" };
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([JSON.stringify(out, null, 1)], { type: "application/json" }));
  a.download = `proto-sketch-${(d.base_root_hash || "").slice(0, 12)}.json`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 5000);
}

function renderDocs() {
  const box = $("documents");
  const d = st.delta?.documents;
  if (!st.delta) { box.className = "small muted"; box.textContent = "Shown after a sketch."; return; }
  if (!d) { box.className = "small muted"; box.textContent = "Not checked for this sketch (turn on \"Also check drawings\")."; return; }
  box.className = "small";
  const s = d.summary || {};
  const views = (d.views || []).filter((v) => v.status === "redrawn" && v.svg).map((v) =>
    `<div><b>${esc(v.view.split("/").pop())}</b> redrawn<img alt="" src="data:image/svg+xml;charset=utf-8,${encodeURIComponent(v.svg)}"></div>`).join("");
  const sched = (d.schedules || []).map((x) => `<div>${esc(x.schedule.split("/").pop())}: ${x.removed.length} rows out, ${x.added.length} rows in</div>`).join("");
  box.innerHTML = `<div>${s.candidate_views || 0} drawings checked, ${s.redrawn_views || 0} draw differently; ${s.changed_schedules || 0} schedules and ${(s.changed_quantities || 0).toLocaleString()} element quantities change.</div>
    ${(d.sheets || []).length ? `<div>Sheets: ${d.sheets.map((x) => esc(x.split("/").pop())).join(", ")}</div>` : ""}
    <div class="views">${views}</div>${sched}
    <p class="muted">Pictures are previews; the PDF sheet render stays the drawing of record.</p>`;
}

function onPick(ud, y, add) {
  if (ud?._overlay) {   // an element of a view-only trade model: shown, never selected for editing
    const box = $("element");
    box.className = "small";
    box.innerHTML = `<div><b>${esc(ud._overlay)}</b> model (view only)</div>
      <div class="kv">${["proto:category", "proto:level", "proto:kind", "proto:element", "proto:shape"].filter((k) => ud[k])
        .map((k) => `<div class="muted">${esc(k.replace("proto:", ""))}</div><div>${esc(ud[k])}</div>`).join("")}</div>
      <p class="muted">Edits apply to the loaded model only. Trade models are shown as Kryptos read them.</p>`;
    return;
  }
  const lv = y == null ? null : floorAt(y * 1000);
  st.pickedFloor = lv ? lv.path : "";
  const p = ud?.["proto:element"];
  if (!p) { if (!add) st.sel = []; }
  else if (add) st.sel = st.sel.includes(p) ? st.sel.filter((x) => x !== p) : st.sel.concat([p]);
  else st.sel = [p];
  view.select(st.sel);
  renderSelection();
}

// Values Proto can change, used only when Proto does not list an element's values itself.
const EDITABLE = {
  ProtoWall: [["thickness", "Thickness"], ["base_offset", "Base offset"], ["top_offset", "Top offset"]],
  ProtoColumn: [["width", "Width"], ["depth", "Depth"], ["diameter", "Diameter"], ["base_offset", "Base offset"], ["top_offset", "Top offset"]],
  ProtoSlab: [["thickness", "Thickness"], ["offset", "Offset from level"]],
};
const LABEL = (a) => a.replace(/^proto:/, "").replace(/_/g, " ").replace(/^./, (c) => c.toUpperCase());
const MAX_ATTRS = 200;

// The selected elements' values, from Proto (cached per version).
async function loadAttrs() {
  const want = st.sel.slice(0, MAX_ATTRS).filter((p) => !st.attrCache.has(p));
  if (!want.length || st.attrsUnsupported) return;
  try {
    const r = await st.proto.elementAttrs(st.project, st.storeRef, want);
    if (r === null) { st.attrsUnsupported = true; return; }
    for (const el of r) st.attrCache.set(el.path, el);
  } catch (e) { showError(e); }
}

function num(v) {
  return typeof v === "number" ? v : null;
}

function valueText(a) {
  if (num(a.value) === null) return esc(Array.isArray(a.value) ? `${a.value.length} points` : a.value);
  return a.unit === "mm" ? ftin(a.value) : `${+a.value.toFixed(3)} ${esc(a.unit || "")}`;
}

function moveEdits(dx, dy) {
  const paths = st.sel.filter((p) => (st.attrCache.get(p)?.move ?? true));
  if (!paths.length) { showError(new Error("Proto cannot move this kind of element.")); return; }
  const key = "move|" + paths.slice().sort().join("|");
  const prev = st.changes.find((c) => c.key === key);
  const [px, py] = prev ? prev.total : [0, 0];
  const tx = Math.round((px + dx) * 10) / 10, ty = Math.round((py + dy) * 10) / 10;
  const dir = (v, pos, neg) => `${ftin(Math.abs(v))} ${v >= 0 ? pos : neg}`;
  const label = `Move ${paths.length > 1 ? paths.length + " elements" : paths[0].split("/").pop().slice(0, 28)} ${dir(tx, "east", "west")}, ${dir(ty, "north", "south")}`;
  const edits = paths.map((p) => ({ target: `${p}.move`, value: [tx, ty], basis: "person" }));
  addEdits(edits, label, { key, total: [tx, ty] });
}

async function renderSelection() {
  const box = $("element");
  if (!st.sel.length) { box.className = "small muted"; box.textContent = "Click an element to select it; shift-click to add more."; return; }
  const my = (st.selSeq = (st.selSeq || 0) + 1);
  await loadAttrs();
  if (my !== st.selSeq) return;
  box.className = "small";
  const uds = st.sel.map((p) => view.userData(p)).filter(Boolean);
  const kinds = [...new Set(uds.map((u) => u["proto:kind"]))];
  const cats = [...new Set(uds.map((u) => u["proto:category"] || u["proto:kind"]))];
  const one = uds.length === 1 ? uds[0] : null;
  const ref = st.attrCache.get(st.sel[0]);
  const lv = st.pickedFloor ? levelsNow().find((l) => l.path === st.pickedFloor) : null;
  let fields = [];
  if (kinds.length === 1 && ref) {
    fields = ref.attrs.filter((a) => a.editable).map((a) => ({ attr: a.attr, label: LABEL(a.attr), a, scope: "element" }));
    for (const a of ref.type?.attrs || []) {
      if (a.editable) fields.push({ attr: a.attr, label: `${LABEL(a.attr)} (type ${ref.type.name}, shared by ${ref.type.instances})`, a, scope: "type" });
    }
  } else if (kinds.length === 1) {
    fields = (EDITABLE[kinds[0]] || []).map(([attr, label]) => ({ attr: "proto:" + attr, label, a: null, scope: "element" }));
  }
  const rows = fields.map((f, i) => {
    const r = f.a?.target ? editRecord(f.a.target) : editRecord(`${st.sel[0]}.${f.attr.replace(/^proto:/, "")}`);
    const cur = f.a ? valueText(f.a) : "";
    return `<div class="prow"><span>${esc(f.label)}</span><span class="v">${cur}${r ? ` → <b>${ftin(r.to)}</b>` : ""}</span>
      <input data-i="${i}" placeholder="new" size="7"></div>`;
  }).join("");
  const canMove = ref ? ref.move : false; // moves need Proto to list the element (same release as moves)
  const readOnly = ref && one ? ref.attrs.filter((a) => !a.editable && a.attr.startsWith("proto:")) : [];
  box.innerHTML = `<div><b>${uds.length.toLocaleString()} selected</b>: ${esc(cats.join(", "))}${lv ? ` on ${esc(lv.name)}` : ""}</div>
    <div class="row"><button id="selSameFloor" class="small">Same kind on this floor</button><button id="selSameAll" class="small">Same kind everywhere</button>
      <button id="selClear" class="small">Clear</button>${lv ? `<button id="showFloor" class="small">Show this floor</button>` : ""}</div>
    ${one?.["proto:shape"] === "bbox" ? `<div class="warn">Placeholder box: Revit's bounding box for this element, not its shape.</div>` : ""}
    ${fields.length ? `<p class="muted">Type a new value or a change (+1 in) and press Enter. It applies to every selected element${st.sel.length > MAX_ATTRS ? ` (values shown for the first ${MAX_ATTRS})` : ""}.</p><div class="params">${rows}</div>`
      : `<p class="muted">${kinds.length > 1 ? "Select one kind of element to edit its values." : "Proto lists no values it can change on this element."}</p>`}
    ${canMove ? `<p class="muted">Move: in Plan view, drag the selection; or type a distance.</p>
      ${wallFace() ? `<div class="prow"><span><b>Move this ${esc(wallFace().compass)} wall in</b> (- = out)</span><span></span><input id="mvin" placeholder="0" size="7"></div>
      <div class="row small"><label><input type="checkbox" id="mvline" checked> whole line</label><label><input type="checkbox" id="mvfloors" checked> all floors</label>
        <span class="muted">Joined walls stretch and floor edges follow.</span></div>` : ""}
      <div class="prow"><span>Move east (- = west)</span><span></span><input id="mvx" placeholder="0" size="7"></div>
      <div class="prow"><span>Move north (- = south)</span><span></span><input id="mvy" placeholder="0" size="7"></div>` : ""}
    ${readOnly.length ? `<details class="cite"><summary>Other values</summary><div class="kv">${readOnly.map((a) => `<div class="muted">${esc(LABEL(a.attr))}</div><div>${valueText(a)}</div>`).join("")}</div></details>` : ""}
    ${one ? `<details class="cite"><summary>Where it comes from</summary><div class="kv">${Object.entries(one).filter(([k]) => !k.startsWith("_") && k !== "name")
      .map(([k, v]) => `<div class="muted">${esc(k)}</div><div>${esc(typeof v === "object" ? JSON.stringify(v) : v)}</div>`).join("")}</div></details>` : ""}`;
  box.querySelectorAll(".params input[data-i]").forEach((el) => el.addEventListener("keydown", (ev) => {
    if (ev.key !== "Enter") return;
    const f = fields[+el.dataset.i], short = f.attr.replace(/^proto:/, "");
    const unit = f.a ? f.a.unit : "mm";
    if (f.scope === "type") {
      const e = typedEdit(f.a.target, `${ref.type.name}.${short}`, el.value, unit, `${ref.type.name} ${short}`);
      if (e && confirm(`This changes ${ref.type.name} for all ${ref.type.instances} elements of that type. Go ahead?`)) addEdits([e], `${e._label} (type, ${ref.type.instances} elements)`);
      return;
    }
    const edits = [];
    for (const p of st.sel) {
      const el2 = st.attrCache.get(p), name = p.split("/").pop();
      const t = el2?.attrs.find((x) => x.attr === f.attr && x.editable)?.target || `${p}.${short}`;
      const e = typedEdit(t, `${name}.${short}`, el.value, unit, `${name.slice(0, 28)} ${short.replace(/_/g, " ")}`);
      if (!e) return;
      edits.push(e);
    }
    addEdits(edits, edits.length > 1 ? `${f.label} ${el.value} on ${edits.length} elements` : edits[0]._label);
  }));
  const typedMove = () => {
    const x = $("mvx").value.trim() ? parseLength($("mvx").value) : { mm: 0 }, y = $("mvy").value.trim() ? parseLength($("mvy").value) : { mm: 0 };
    if (!x || !y) { showError(new Error("Type distances like 2'-0\" or -300 mm.")); return; }
    if (x.mm || y.mm) moveEdits(x.mm, y.mm);
  };
  if (canMove && wallFace()) $("mvin").onkeydown = (ev) => {
    if (ev.key !== "Enter") return;
    const d = parseLength($("mvin").value);
    if (!d) { showError(new Error("Type a distance like 10' or 3000 mm.")); return; }
    faceMove(d.mm, $("mvline").checked, $("mvfloors").checked);
  };
  if (canMove) { $("mvx").onkeydown = $("mvy").onkeydown = (ev) => { if (ev.key === "Enter") typedMove(); }; }
  const same = (sameFloor) => {
    const r0 = one || uds[0];
    const k = r0["proto:kind"], c = r0["proto:category"], lvl = r0["proto:level"];
    st.sel = view.find((u) => u["proto:kind"] === k && (u["proto:category"] || "") === (c || "")
      && (!sameFloor || !lvl || u["proto:level"] === lvl)).slice(0, 500);
    view.select(st.sel); renderSelection();
  };
  $("selSameFloor").onclick = () => same(true);
  $("selSameAll").onclick = () => same(false);
  $("selClear").onclick = () => { st.sel = []; view.select([]); renderSelection(); };
  if (lv) $("showFloor").onclick = () => { $("floor").value = lv.path; applyFloor(true); };
}

// Which way a plan direction faces, in model axes (+y = plan north of the model).
function compassOf(v) {
  const a = (Math.atan2(v[0], v[1]) * 180 / Math.PI + 360) % 360;
  return ["north", "north-east", "east", "south-east", "south", "south-west", "west", "north-west"][Math.round(a / 45) % 8];
}

// The selected wall's centreline (plan points, mm) when exactly one wall is selected and Proto gave its values.
function wallFace() {
  if (st.sel.length !== 1) return null;
  const ax = st.attrCache.get(st.sel[0])?.attrs?.find((x) => x.attr === "proto:axis")?.value;
  if (!(Array.isArray(ax) && ax.length >= 2)) return null;
  // Inward = across the wall's centreline, toward the building's plan centre; the compass word names the
  // outward side (model +y = plan north, as Proto takes it).
  const a = ax[0], b = ax[ax.length - 1], L = Math.hypot(b[0] - a[0], b[1] - a[1]);
  if (!L) return null;
  let n = [-(b[1] - a[1]) / L, (b[0] - a[0]) / L];
  const c = view.planCentre();
  if ((c[0] - a[0]) * n[0] + (c[1] - a[1]) * n[1] < 0) n = [-n[0], -n[1]];
  return { inward: n, compass: compassOf([-n[0], -n[1]]) };
}

// One associative wall move: Proto carries the joined walls, slab edges and hosted elements, and with
// line/floors the rest of that face. The distance is the person's; moves of the same wall add up.
function faceMove(mm, line, floors) {
  const p = st.sel[0], f = wallFace(), name = p.split("/").pop().slice(0, 28);
  const key = `face|${p}|${line}|${floors}`;
  const prev = st.changes.find((c) => c.key === key);
  const total = Math.round(((prev ? prev.total : 0) + mm) * 10) / 10;
  const v = [Math.round(f.inward[0] * total * 10) / 10, Math.round(f.inward[1] * total * 10) / 10];
  const scope = [line ? "whole line" : "", floors ? "all floors" : ""].filter(Boolean).join(", ");
  const label = `Move the ${f.compass} wall ${name} ${ftin(Math.abs(total))} ${total >= 0 ? "in" : "out"}${scope ? ` (${scope})` : ""}`;
  const e = { target: `${p}.move`, value: v, basis: "person" };
  if (line) e.line = true;
  if (floors) e.floors = "all";
  addEdits([e], label, { key, total });
}

// Levels at their current height: the stored elevation, or where the sketch moved it.
function levelsNow() {
  const moved = new Map((st.delta?.summary?.levels_changed || []).filter((c) => /elevation/.test(c.attr || "elevation"))
    .map((c) => [c.path, c.to]));
  return st.levels.map((l) => ({ ...l, elev: +(moved.has(l.path) ? moved.get(l.path) : l.elevation) }))
    .sort((a, b) => a.elev - b.elev);
}

function floorAt(mm) {
  let hit = null;
  for (const l of levelsNow()) if (l.elev <= mm + 50) hit = l;
  return hit;
}

function renderFloors() {
  const sel = $("floor");
  sel.innerHTML = `<option value="">All floors</option>` + [...st.levels].reverse()
    .map((l) => `<option value="${esc(l.path)}">${esc(l.name)} (${ftin(+l.elevation)})</option>`).join("");
  sel.disabled = !st.levels.length;
  if (!st.levels.length) $("drawingNote").textContent = "Proto did not list this version's levels.";
  applyFloor();
}

function viewFor(level) {
  if (!st.views || !level) return null;
  return st.views.find((v) => (v.kind || "plan") === "plan"
    && (v.level === level.path || v.level === level.name || v.level_name === level.name)) || null;
}

function applyFloor(refit = false) {
  if (!view?.root) return;
  const path = $("floor").value, plan = document.querySelector('input[name="mode"]:checked').value === "plan";
  const ls = levelsNow(), i = ls.findIndex((l) => l.path === path);
  if (i < 0) {
    view.setRange(null);
  } else {
    const lo = ls[i].elev - 500, next = ls[i + 1] ? ls[i + 1].elev - 10 : Infinity;
    const hi = plan && $("cut").checked ? Math.min(ls[i].elev + CUT_MM, next) : next;
    view.setRange([lo / 1000, hi / 1000], plan ? "filter" : "clip");
  }
  if (plan !== !!view.planBox) view.setPlan(plan);
  else if (refit) view.fit();
  renderFloorEdit(i < 0 ? null : ls[i]);
  const v = i < 0 ? null : viewFor(ls[i]);
  $("openDrawing").hidden = !v;
  $("drawingNote").textContent = st.views ? (i < 0 ? "pick a floor to open Proto's plan drawing." : v ? "Proto has a plan drawing of this floor." : "Proto has no plan drawing of this floor.")
    : "Proto's own plan drawing opens when Proto offers it.";
}

function renderFloorEdit(l) {
  const box = $("floorEdit");
  if (!l) { box.innerHTML = ""; return; }
  const r = l.target ? editRecord(l.target) : null;
  box.innerHTML = `<div class="prow"><span>Elevation ${ftin(l.elev)}${r ? " (changed)" : ""}</span><span></span>
    ${l.target ? `<input id="elevIn" placeholder="new" size="7">` : ""}</div>
    ${l.target ? "" : `<div class="muted">This floor's height follows a design value (${esc(l.expr || "")}); change that value above.</div>`}`;
  if (l.target) $("elevIn").onkeydown = (ev) => {
    if (ev.key !== "Enter") return;
    const name = l.path.split("/").pop();
    const e = typedEdit(l.target, `${name}.elevation`, ev.target.value, "mm", `${l.name} elevation`);
    if (e) addEdits([e]);
  };
}

async function openDrawing() {
  const ls = levelsNow(), l = ls.find((x) => x.path === $("floor").value), v = viewFor(l);
  if (!v) return;
  busy("Proto is drawing the plan…");
  try {
    const cats = st.hidden.size ? [...(view.counts || new Map())].filter(([t]) => !st.hidden.has(t)).flatMap(([, m]) => [...m.keys()]) : [];
    const svg = await st.proto.view(st.project, st.storeRef, v.path || v.name, cats);
    $("drawingImg").src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
    $("drawingTitle").textContent = `${v.name} · ${l.name} · drawn by Proto${st.delta ? " (stored design, not the sketch)" : ""}`;
    $("drawing").hidden = false;
  } catch (e) { showError(e); }
  busy("");
}

function renderTrades() {
  const box = $("trades");
  const counts = view.counts || new Map();
  box.className = "params small";
  box.innerHTML = TRADES.map((t) => {
    const m = counts.get(t) || new Map(), n = [...m.values()].reduce((a, b) => a + b, 0);
    const cats = [...m.entries()].sort((a, b) => b[1] - a[1]).map(([c, k]) => `${esc(c)} ${k.toLocaleString()}`).join(", ");
    return `<label><input type="checkbox" data-t="${esc(t)}" ${st.hidden.has(t) ? "" : "checked"} ${n ? "" : "disabled"}>
      <span>${esc(t)}</span><span class="v">${n ? n.toLocaleString() : "none in this model"}</span></label>${cats ? `<div class="cats">${cats}</div>` : ""}`;
  }).join("");
  box.querySelectorAll("input").forEach((el) => el.addEventListener("change", () => {
    el.checked ? st.hidden.delete(el.dataset.t) : st.hidden.add(el.dataset.t);
    view.setHiddenTrades(st.hidden);
  }));
}

function loadBasis(text) {
  st.basis = checkBasis(JSON.parse(text));
  renderBudget();
}

async function pollVersions() {
  if (!auth.current() || !st.storeRef || document.hidden) return;
  try {
    const v = await st.proto.versions(st.project);
    if (v.length && v[v.length - 1].store_ref !== st.versions[st.versions.length - 1]?.store_ref) $("newVersion").hidden = false;
  } catch (_) { /* quiet: polling only */ }
}

// A change sent as a link (for example by Claude with the Proto connector):
//   #project=<id>&store_ref=<ref>&change=<base64url of {"label": "...", "edits": [{target, value, basis, by?}]}>
// The fragment never reaches a server. It is kept for the sign-in round trip and offered to the person, who
// applies or ignores it; nothing is sketched until they say so.
const LINK_KEY = "proto-viewer.link";
const VERSION_KEY = "proto-viewer.version.";
function readLink() {
  const h = new URLSearchParams(location.hash.slice(1));
  let raw = null;
  if (h.get("change")) {
    raw = { project: h.get("project") || "", store_ref: h.get("store_ref") || "", change: h.get("change") };
    sessionStorage.setItem(LINK_KEY, JSON.stringify(raw));
  } else {
    try { raw = JSON.parse(sessionStorage.getItem(LINK_KEY) || "null"); } catch (_) { raw = null; }
  }
  if (!raw) return null;
  try {
    const b64 = raw.change.replace(/-/g, "+").replace(/_/g, "/");
    const text = new TextDecoder().decode(Uint8Array.from(atob(b64), (c) => c.charCodeAt(0)));
    const ch = JSON.parse(text);
    const edits = (ch.edits || []).filter((e) => typeof e.target === "string" && e.value !== undefined && ["person", "rule"].includes(e.basis));
    if (!edits.length || edits.length !== (ch.edits || []).length) throw new Error("The link's change has edits Proto would not take (each needs target, value and basis person or rule).");
    if (raw.project && !$("project").value) $("project").value = raw.project;
    return { project: raw.project, store_ref: raw.store_ref, label: String(ch.label || "Change from a link").slice(0, 200), edits };
  } catch (e) {
    sessionStorage.removeItem(LINK_KEY);
    showError(new Error(`This link's change could not be read: ${e.message}`));
    return null;
  }
}
function dropLink() {
  sessionStorage.removeItem(LINK_KEY);
  history.replaceState(null, "", location.pathname + location.search);
  $("linkChange").hidden = true;
}
function offerLink(link) {
  const box = $("linkChange");
  const wrong = link.store_ref && link.store_ref !== st.storeRef;
  box.innerHTML = `<div><b>A link proposes a change</b></div><div>${esc(link.label)}</div>
    <div class="muted">${link.edits.length.toLocaleString()} edits to Proto${wrong ? `; <span class="warn">made for another stored version</span>` : ""}. Nothing changes until you apply it.</div>
    <details class="cite"><summary>The edits</summary><pre>${esc(JSON.stringify(link.edits.slice(0, 50), null, 1))}${link.edits.length > 50 ? "\n…" : ""}</pre></details>
    <div class="row"><button id="linkApply">Apply</button><button id="linkIgnore">Ignore</button></div>`;
  box.hidden = false;
  $("linkApply").onclick = async () => { const l = link; dropLink(); await addEdits(l.edits.map((e) => ({ ...e })), l.label, { key: "link|" + l.label }); };
  $("linkIgnore").onclick = dropLink;
}

let view;
async function main() {
  if (auth.handOffToOpener()) return;   // this is the sign-in window: the page that opened it takes over
  st.cfg = await (await fetch("config.json", { cache: "no-store" })).json();
  view = new ModelView($("canvas"), onPick);
  view.onMove = (dx, dy) => moveEdits(dx, dy);
  st.proto = new Proto(st.cfg.protoUrl, () => auth.current()?.token);
  $("project").value = new URLSearchParams(location.hash.slice(1)).get("project") || st.cfg.project || "";
  const dev = st.cfg.devToken && /^http:\/\/(127\.0\.0\.1|localhost)(:|\/|$)/.test(st.cfg.protoUrl);
  try {
    if (dev) auth.useDevToken(st.cfg.devToken);
    else await auth.completeSignIn(st.cfg);
  } catch (e) { showError(e); }
  try { const saved = localStorage.getItem(BASIS_KEY); if (saved) loadBasis(saved); } catch (_) { localStorage.removeItem(BASIS_KEY); }

  $("signIn").onclick = () => auth.signIn(st.cfg).catch(showError);
  $("stay").onclick = () => auth.continueInWindow(st.cfg).catch(showError);
  auth.onChange((e) => { if (e) showError(e); renderWho(); });
  setInterval(renderWho, 10e3);
  $("signOut").onclick = () => { auth.signOut(); renderWho(); };
  $("project").onchange = loadVersions;
  $("version").onchange = () => { st.storeRef = $("version").value; renderWho(); };
  $("load").onclick = loadModel;
  $("reload").onclick = async () => { $("newVersion").hidden = true; await loadVersions(); await loadModel(); };
  $("docs").onchange = () => sketch(st.changes);
  $("undo").onclick = async () => { st.changes = (st.undo || []).pop() || []; await sketch(st.changes); renderChanges(); };
  $("clearChanges").onclick = async () => { st.undo = (st.undo || []).concat([st.changes.slice()]); st.changes = []; await sketch([]); renderChanges(); };
  $("below").onchange = () => view.setShowBelow($("below").checked);
  $("runEdits").onclick = async () => {
    let list;
    try { list = JSON.parse($("edits").value || "[]"); } catch (e) { showError(new Error(`Edits are not valid JSON: ${e.message}`)); return; }
    st.undo = (st.undo || []).concat([st.changes.slice()]);
    st.changes = list.map((e) => ({ key: e.target, label: `${e.target} = ${e.value}`, edits: [e] }));
    await sketch(st.changes); renderChanges();
  };
  $("copyEdits").onclick = () => navigator.clipboard.writeText($("keepEdits").value);
  $("ghost").onchange = () => view.setGhost($("ghost").checked);
  $("fit").onclick = () => view.root && view.fit();
  $("floor").onchange = () => applyFloor(true);
  document.querySelectorAll('input[name="mode"]').forEach((el) => { el.onchange = () => applyFloor(true); });
  $("cut").onchange = () => applyFloor(true);
  $("openDrawing").onclick = openDrawing;
  $("closeDrawing").onclick = () => { $("drawing").hidden = true; };
  $("overlayAdd").onclick = addOverlay;
  $("tradesAll").onclick = () => { st.hidden = new Set(); view.setHiddenTrades(st.hidden); renderTrades(); };
  $("basisFile").onchange = async (e) => {
    const f = e.target.files[0];
    if (!f) return;
    try { const t = await f.text(); loadBasis(t); localStorage.setItem(BASIS_KEY, t); showError(null); } catch (err) { showError(err); }
  };
  renderWho();
  const link = readLink();
  await loadVersions();
  if (link && auth.current() && [...$("version").options].some((o) => o.value === link.store_ref)) {
    $("version").value = st.storeRef = link.store_ref;
  }
  if (auth.current() && st.storeRef) {
    await loadModel();
    if (link && auth.current()) offerLink(link);
  }
  setInterval(pollVersions, 15000);
}

main().catch(showError);
