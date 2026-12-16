import * as auth from "./auth.js";
import { Proto } from "./proto.js";
import { ModelView } from "./scene.js";
import { checkBasis, money, price, protoColumnCY } from "./budget.js";

const $ = (id) => document.getElementById(id);
const BASIS_KEY = "proto-viewer.basis";
const st = { cfg: null, proto: null, project: "", storeRef: "", root: "", params: [], levels: [], picked: new Set(),
  delta: null, seq: 0, basis: null, versions: [] };

function esc(s) {
  return String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}

function ftin(mm) {
  const inches = mm / 25.4, sign = inches < 0 ? "-" : "";
  const a = Math.abs(inches), ft = Math.floor(a / 12), inch = Math.round((a - ft * 12) * 8) / 8;
  return `${sign}${ft}'-${inch}"`;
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
  if (e.status === 401) { auth.signOut(); renderWho(); }
}

function renderWho() {
  const s = auth.current();
  $("who").textContent = s ? `Signed in as ${auth.who()}` : "Not signed in";
  $("signIn").hidden = !!s;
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
    sel.innerHTML = v.map((x, i) => `<option value="${esc(x.store_ref)}">${i === v.length - 1 ? "Latest: " : ""}${esc(x.root_hash.slice(0, 12))}</option>`).join("");
    if (v.length) sel.value = v[v.length - 1].store_ref;
    st.storeRef = sel.value;
    $("loadInfo").textContent = v.length ? `${v.length} stored version${v.length > 1 ? "s" : ""}` : "Proto has no stored version of this project yet.";
    showError(null);
  } catch (e) { showError(e); }
  renderWho();
}

async function loadModel() {
  st.storeRef = $("version").value;
  st.root = (st.versions.find((v) => v.store_ref === st.storeRef) || {}).root_hash || "";
  busy("Loading the model from Proto…");
  showError(null);
  try {
    const t0 = performance.now();
    const [buf, p] = await Promise.all([st.proto.model(st.project, st.storeRef), st.proto.parameters(st.project, st.storeRef)]);
    busy("Drawing…");
    const info = await view.load(buf);
    st.delta = null;
    st.params = (p?.parameters || []).filter((x) => x.target);
    st.levels = p?.levels || [];
    st.picked = new Set();
    renderParams();
    $("loadInfo").textContent = `${info.elements.toLocaleString()} elements · ${(buf.byteLength / 1e6).toFixed(1)} MB · ${((performance.now() - t0) / 1000).toFixed(1)} s`;
    renderBudget(); renderDocs(); $("element").innerHTML = "Click an element to see where it comes from.";
  } catch (e) { showError(e); }
  busy("");
}

function renderParams() {
  const box = $("params");
  if (!st.params.length) {
    box.innerHTML = `<span class="muted">Proto did not list this version's parameters. Use "Edit by hand" below.</span>`;
    return;
  }
  box.innerHTML = st.params.map((p, i) => `<label title="${esc(p.target)}"><input type="checkbox" data-i="${i}" ${st.picked.has(p.target) ? "checked" : ""}>
    <span>${esc(p.name)}</span><span class="v">${p.unit === "mm" ? ftin(p.value) : esc(p.value + " " + (p.unit || ""))}</span></label>`).join("");
  box.querySelectorAll("input").forEach((el) => el.addEventListener("change", () => {
    const t = st.params[+el.dataset.i].target;
    el.checked ? st.picked.add(t) : st.picked.delete(t);
    scheduleSketch();
  }));
}

function pick(fn) {
  st.picked = new Set(st.params.filter(fn).map((p) => p.target));
  renderParams();
  scheduleSketch();
}

// "Typical": the parameters that share the most common value (the repeated floor-to-floor), found from the
// version itself; nothing about a building is written here.
function typical(p) {
  const counts = new Map();
  for (const x of st.params) counts.set(x.value, (counts.get(x.value) || 0) + 1);
  const top = [...counts.entries()].sort((a, b) => b[1] - a[1])[0];
  return top && top[1] > 1 && p.value === top[0];
}

function sliderEdits() {
  const n = +$("deltaNum").value;
  if (!n || !st.picked.size) return [];
  const sign = n < 0 ? "-" : "+";
  return [...st.picked].map((t) => ({ target: t, value: `${t} ${sign} ${Math.abs(n)} in`, basis: "rule" }));
}

let timer = null;
function scheduleSketch() {
  clearTimeout(timer);
  timer = setTimeout(() => sketch(sliderEdits()), 350);
}

async function sketch(edits) {
  if (!st.storeRef || !view.root) return;
  const my = ++st.seq;
  $("edits").value = JSON.stringify(edits, null, 1);
  if (!edits.length) {
    view.reset(); st.delta = null;
    $("sketchInfo").textContent = ""; $("keep").hidden = true;
    renderBudget(); renderDocs();
    return;
  }
  busy("Proto is rebuilding what moves…");
  showError(null);
  const t0 = performance.now();
  try {
    const d = await st.proto.sketch(st.project, st.storeRef, edits, $("docs").checked);
    if (my !== st.seq) return; // a newer change was asked for meanwhile
    const r = await view.apply(d);
    st.delta = d;
    const s = d.summary || {};
    const secs = ((performance.now() - t0) / 1000).toFixed(1);
    $("sketchInfo").innerHTML = `${(s.touched || 0).toLocaleString()} elements changed: ${(s.moved || 0).toLocaleString()} moved, ${(s.replaced || 0).toLocaleString()} reshaped, ${s.added || 0} added, ${s.removed || 0} removed.
      ${(s.levels_changed || []).length} levels move. <span class="muted">${secs} s round trip</span>
      ${r.missing.length ? `<div class="warn">${r.missing.length} changed elements had no shape in the reply.</div>` : ""}
      ${d.note ? `<div class="muted">${esc(d.note)}</div>` : ""}`;
    $("keep").hidden = false;
    $("keepEdits").value = JSON.stringify(edits, null, 1);
    renderBudget(); renderDocs();
  } catch (e) {
    if (my === st.seq) showError(e);
  }
  if (my === st.seq) busy("");
}

function citeHtml(cites) {
  return (cites || []).map((c) => {
    const link = c.link && /^https:\/\//.test(c.link) ? ` <a href="${esc(c.link)}" target="_blank" rel="noopener noreferrer">open</a>` : "";
    return `<div><b>${esc(c.file_name)}</b>, ${esc(c.locator)}${link}<div class="quote">${esc(c.quote)}</div></div>`;
  }).join("");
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

function onPick(ud) {
  const box = $("element");
  if (!ud) { box.className = "small muted"; box.textContent = "Click an element to see where it comes from."; return; }
  box.className = "small";
  const rows = Object.entries(ud).filter(([k]) => !k.startsWith("_") && k !== "name")
    .map(([k, v]) => `<div class="muted">${esc(k)}</div><div>${esc(typeof v === "object" ? JSON.stringify(v) : v)}</div>`).join("");
  box.innerHTML = `${ud._sketch ? `<div class="warn">Shown as sketched (${esc(ud._sketch)})</div>` : ""}<div class="kv">${rows}</div>`;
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

let view;
async function main() {
  st.cfg = await (await fetch("config.json", { cache: "no-store" })).json();
  view = new ModelView($("canvas"), onPick);
  st.proto = new Proto(st.cfg.protoUrl, () => auth.current()?.token);
  $("project").value = new URLSearchParams(location.hash.slice(1)).get("project") || st.cfg.project || "";
  const dev = st.cfg.devToken && /^http:\/\/(127\.0\.0\.1|localhost)(:|\/|$)/.test(st.cfg.protoUrl);
  try {
    if (dev) auth.useDevToken(st.cfg.devToken);
    else await auth.completeSignIn(st.cfg);
  } catch (e) { showError(e); }
  try { const saved = localStorage.getItem(BASIS_KEY); if (saved) loadBasis(saved); } catch (_) { localStorage.removeItem(BASIS_KEY); }

  $("signIn").onclick = () => auth.signIn(st.cfg).catch(showError);
  $("signOut").onclick = () => { auth.signOut(); renderWho(); };
  $("project").onchange = loadVersions;
  $("version").onchange = () => { st.storeRef = $("version").value; renderWho(); };
  $("load").onclick = loadModel;
  $("reload").onclick = async () => { $("newVersion").hidden = true; await loadVersions(); await loadModel(); };
  $("selTypical").onclick = () => pick(typical);
  $("selAll").onclick = () => pick(() => true);
  $("selNone").onclick = () => pick(() => false);
  $("delta").oninput = () => { $("deltaNum").value = $("delta").value; scheduleSketch(); };
  $("deltaNum").oninput = () => { $("delta").value = $("deltaNum").value; scheduleSketch(); };
  $("docs").onchange = scheduleSketch;
  $("resetChange").onclick = () => { $("delta").value = 0; $("deltaNum").value = 0; sketch([]); };
  $("runEdits").onclick = () => {
    try { sketch(JSON.parse($("edits").value || "[]")); } catch (e) { showError(new Error(`Edits are not valid JSON: ${e.message}`)); }
  };
  $("copyEdits").onclick = () => navigator.clipboard.writeText($("keepEdits").value);
  $("ghost").onchange = () => view.setGhost($("ghost").checked);
  $("fit").onclick = () => view.root && view.fit();
  $("basisFile").onchange = async (e) => {
    const f = e.target.files[0];
    if (!f) return;
    try { const t = await f.text(); loadBasis(t); localStorage.setItem(BASIS_KEY, t); showError(null); } catch (err) { showError(err); }
  };
  renderWho();
  await loadVersions();
  if (auth.current() && st.storeRef) loadModel();
  setInterval(pollVersions, 15000);
}

main().catch(showError);
