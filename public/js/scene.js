// Three.js scene: draws Proto's preview.glb and applies Proto's live delta (proto-live-delta/0).
import * as THREE from "../vendor/three/three.module.js";
import { GLTFLoader } from "../vendor/three/addons/loaders/GLTFLoader.js";
import { OrbitControls } from "../vendor/three/addons/controls/OrbitControls.js";
import { categoryOf, tradeOf } from "./trades.js";

const COLORS = { base: 0xc9ccd1, moved: 0x2f6fde, replaced: 0xe8892b, added: 0x2fae5a, picked: 0xf2d22e };

function mat(color, ghost = false) {
  return new THREE.MeshStandardMaterial({ color, flatShading: true, roughness: 0.85, metalness: 0,
    transparent: ghost, opacity: ghost ? 0.12 : 1, depthWrite: !ghost, side: THREE.DoubleSide });
}

const MATS = {
  base: mat(COLORS.base), ghost: mat(COLORS.base, true), moved: mat(COLORS.moved),
  replaced: mat(COLORS.replaced), added: mat(COLORS.added), picked: mat(COLORS.picked),
  cut: mat(0x4a5263), cutGhost: mat(0x4a5263, true),
};
const FLAT = new Set(["ProtoSlab", "ProtoRoof", "ProtoCeiling"]); // seen from above, these are the floor, not cut

function elementOf(obj) {
  for (let o = obj; o; o = o.parent) {
    if (o.userData && o.userData["proto:element"]) return o;
  }
  return null;
}

function setMaterial(obj, m) {
  obj.traverse((o) => { if (o.isMesh) o.material = m; });
}

// The colour an element should have (kept so a selection can be undone onto the right one).
function paint(obj, m) {
  obj.userData._mat = m;
  if (!obj.userData._selected) setMaterial(obj, m);
}

export class ModelView {
  constructor(canvas, onPick) {
    this.renderer = new THREE.WebGLRenderer({ canvas, antialias: true, logarithmicDepthBuffer: true });
    this.renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
    this.scene = new THREE.Scene();
    this.scene.background = new THREE.Color(0xf4f5f7);
    this.camera = new THREE.PerspectiveCamera(40, 1, 0.1, 5000);
    this.persp = this.camera;
    this.orbit = new OrbitControls(this.persp, canvas);
    this.orbit.enableDamping = true;
    this.ortho = new THREE.OrthographicCamera(-1, 1, 1, -1, 0.1, 5000);
    this.ortho.up.set(0, 0, -1); // plan: model north (+Y, glTF -Z) at the top of the screen
    this.pan = new OrbitControls(this.ortho, canvas);
    this.pan.enableRotate = false;
    this.pan.screenSpacePanning = true;
    this.pan.enabled = false;
    this.controls = this.orbit;
    this.renderer.localClippingEnabled = false;
    this.range = null; // [lo, hi] metres (glTF Y) kept visible, or null
    this.hiddenTrades = new Set();
    this.scene.add(new THREE.HemisphereLight(0xffffff, 0x8a8f99, 2.2));
    const sun = new THREE.DirectionalLight(0xffffff, 1.6);
    sun.position.set(-1, 2, 1.5);
    this.scene.add(sun);
    this.byPath = new Map();
    this.state = { touched: new Set(), extra: [], ghost: false, picked: null };
    this.showBelow = false;
    this.onPick = onPick;
    this._resize();
    new ResizeObserver(() => this._resize()).observe(canvas);
    let down = null;
    canvas.addEventListener("pointerdown", (e) => {
      down = [e.clientX, e.clientY];
      this._dragStart(e);
    }, { capture: true });
    canvas.addEventListener("pointermove", (e) => this._dragMove(e));
    canvas.addEventListener("pointerup", (e) => {
      if (this.drag) { this._dragEnd(e); down = null; return; }
      if (down && Math.hypot(e.clientX - down[0], e.clientY - down[1]) < 4) this._pick(e);
    });
    const loop = () => { this.controls.update(); this.renderer.render(this.scene, this.camera); requestAnimationFrame(loop); };
    loop();
  }

  _resize() {
    const c = this.renderer.domElement;
    const w = c.clientWidth || 800, h = c.clientHeight || 600;
    this.renderer.setSize(w, h, false);
    this.aspect = w / h;
    this.persp.aspect = w / h;
    this.persp.updateProjectionMatrix();
    if (this.planBox) this._frameOrtho();
  }

  parse(buffer) {
    return new Promise((res, rej) => new GLTFLoader().parse(buffer, "", res, rej));
  }

  async load(buffer) {
    if (this.root) this.scene.remove(this.root);
    for (const r of (this.overlays || new Map()).values()) this.scene.remove(r);
    this.overlays = new Map();
    const gltf = await this.parse(buffer);
    this.root = gltf.scene;
    this.byPath.clear();
    this.state = { touched: new Set(), extra: [], ghost: this.state.ghost, plan: this.state.plan, picked: null };
    this.root.updateMatrixWorld(true);
    this.root.traverse((o) => {
      if (o.isMesh && !o.geometry.attributes.normal) o.geometry.computeVertexNormals();
      const p = o.userData && o.userData["proto:element"];
      if (p && !this.byPath.has(p)) {
        this.byPath.set(p, o);
        o.userData._home = o.position.clone();
      }
    });
    for (const o of this.byPath.values()) {
      paint(o, this.baseMaterial(o));
      o.userData._box = new THREE.Box3().setFromObject(o);
    }
    const below = this.markBelow();
    this.retag();
    this.scene.add(this.root);
    this._vis();
    this.fit();
    return { elements: this.byPath.size, below, meta: gltf.asset?.extras || gltf.parser?.json?.asset?.extras || {},
      untagged: [...this.byPath.values()].filter((o) => !o.userData["proto:category"]).length };
  }

  // Another stored model (a trade's package in the same coordinates) shown beside the editable one.
  // Its elements are keyed "<label>::<path>", flagged _overlay, and take part in trades, floors and
  // the below-building rule; they are never edited or sent to Proto as the loaded model's elements.
  async addOverlay(buffer, label) {
    this.removeOverlay(label);
    const gltf = await this.parse(buffer);
    const root = gltf.scene;
    root.updateMatrixWorld(true);
    let n = 0;
    root.traverse((o) => {
      if (o.isMesh && !o.geometry.attributes.normal) o.geometry.computeVertexNormals();
      const p = o.userData && o.userData["proto:element"];
      const key = p && `${label}::${p}`;
      if (key && !this.byPath.has(key)) {
        o.userData._overlay = label;
        o.userData._home = o.position.clone();
        this.byPath.set(key, o);
        paint(o, this.baseMaterial(o));
        o.userData._box = new THREE.Box3().setFromObject(o);
        n++;
      }
    });
    this.overlays.set(label, root);
    this.scene.add(root);
    this.markBelow();
    this.retag();
    return { elements: n };
  }

  removeOverlay(label) {
    const r = this.overlays?.get(label);
    if (!r) return;
    this.scene.remove(r);
    this.overlays.delete(label);
    for (const k of [...this.byPath.keys()]) if (k.startsWith(label + "::")) this.byPath.delete(k);
    this.retag();
  }

  // Group elements into trades; `extra` ({path: {category, level, kind}}) fills what the glTF lacks.
  retag(extra) {
    if (extra) {
      for (const [p, v] of Object.entries(extra)) {
        const o = this.byPath.get(p);
        if (!o || !v) continue;
        if (v.category && !o.userData["proto:category"]) o.userData["proto:category"] = v.category;
        if (v.level && !o.userData["proto:level"]) o.userData["proto:level"] = v.level;
      }
    }
    this.counts = new Map(); // trade -> Map(category -> n)
    for (const o of this.byPath.values()) {
      const t = tradeOf(o.userData), c = categoryOf(o.userData);
      o.userData._trade = t;
      if (!this.counts.has(t)) this.counts.set(t, new Map());
      this.counts.get(t).set(c, (this.counts.get(t).get(c) || 0) + 1);
    }
    if (this.root) this._vis();
  }

  // What is on screen now: the whole model, or only what lies in the kept height range.
  shownBox() {
    if (!this.range) return new THREE.Box3().setFromObject(this.root);
    const box = new THREE.Box3();
    for (const o of this.byPath.values()) {
      const b = o.userData._box;
      if (o.visible && b && (this.rangeMode === "filter" || (b.max.y >= this.range[0] && b.min.y <= this.range[1]))) box.union(b);
    }
    return box.isEmpty() ? new THREE.Box3().setFromObject(this.root) : box;
  }

  fit() {
    if (this.planBox) { this.setPlan(true); return; }
    const box = this.shownBox();
    const size = box.getSize(new THREE.Vector3()), centre = box.getCenter(new THREE.Vector3());
    const r = size.length() / 2;
    this.camera.near = r / 500;
    this.camera.far = r * 20;
    this.camera.position.copy(centre).add(new THREE.Vector3(r * 1.3, r * 0.7, r * 1.6));
    this.camera.updateProjectionMatrix();
    this.controls.target.copy(centre);
  }

  baseMaterial(o) {
    if (this.state.plan && o && !FLAT.has(o.userData["proto:kind"])) return this.state.ghost ? MATS.cutGhost : MATS.cut;
    return this.state.ghost ? MATS.ghost : MATS.base;
  }

  _recolour() {
    for (const [p, o] of this.byPath) if (!this.state.touched.has(p)) paint(o, this.baseMaterial(o));
  }

  setGhost(on) {
    this.state.ghost = on;
    this._recolour();
  }

  // Put back everything the last delta touched.
  reset() {
    for (const p of this.state.touched) {
      const o = this.byPath.get(p);
      if (!o) continue;
      o.position.copy(o.userData._home);
      o.userData._gone = false;
      paint(o, this.baseMaterial(o));
    }
    for (const x of this.state.extra) x.parent?.remove(x);
    this.state.touched = new Set();
    this.state.extra = [];
    this._vis();
  }

  // Apply a delta against the loaded version (never against the previous delta).
  async apply(delta) {
    this.reset();
    let fresh = new Map();
    if (delta.glb_base64) {
      const bin = Uint8Array.from(atob(delta.glb_base64), (c) => c.charCodeAt(0));
      const g = await this.parse(bin.buffer);
      g.scene.traverse((o) => {
        if (o.isMesh && !o.geometry.attributes.normal) o.geometry.computeVertexNormals();
        const p = o.userData && o.userData["proto:element"];
        if (p && !fresh.has(p)) fresh.set(p, o);
      });
    }
    const missing = [];
    for (const op of delta.ops || []) {
      const p = op.element;
      const o = this.byPath.get(p);
      if (op.op === "move") {
        if (!o) { missing.push(p); continue; }
        const [x, y, z] = op.translate.map((v) => v / 1000); // mm, Z up -> m, Y up
        o.position.copy(o.userData._home).add(new THREE.Vector3(x, z, -y));
        paint(o, MATS.moved);
        this.state.touched.add(p);
      } else if (op.op === "replace" || op.op === "add") {
        const n = fresh.get(p);
        if (o) { o.userData._gone = true; this.state.touched.add(p); }
        if (!n) { missing.push(p); continue; }
        n.updateMatrixWorld(true);
        const copy = n.clone();
        copy.applyMatrix4(n.parent ? n.parent.matrixWorld : new THREE.Matrix4());
        copy.userData = { ...n.userData, _sketch: op.op, _trade: tradeOf(n.userData) };
        paint(copy, op.op === "add" ? MATS.added : MATS.replaced);
        this.root.add(copy);
        this.state.extra.push(copy);
      } else if (op.op === "remove") {
        if (o) { o.userData._gone = true; this.state.touched.add(p); }
      }
    }
    this._vis();
    return { missing };
  }

  _pick(e) {
    const c = this.renderer.domElement.getBoundingClientRect();
    const v = new THREE.Vector2(((e.clientX - c.left) / c.width) * 2 - 1, -((e.clientY - c.top) / c.height) * 2 + 1);
    const ray = new THREE.Raycaster();
    ray.setFromCamera(v, this.camera);
    const shown = (o) => { for (let x = o; x; x = x.parent) if (!x.visible) return false; return true; };
    const hits = ray.intersectObject(this.root, true).filter((h) => shown(h.object) && h.object.material !== MATS.ghost
      && (!this.range || this.rangeMode === "filter" || (h.point.y >= this.range[0] - 1e-3 && h.point.y <= this.range[1] + 1e-3)));
    const el = hits.length ? elementOf(hits[0].object) : null;
    this.onPick(el ? { ...el.userData } : null, hits.length ? hits[0].point.y : null, e.shiftKey || e.ctrlKey || e.metaKey);
  }

  _ray(e) {
    const c = this.renderer.domElement.getBoundingClientRect();
    const v = new THREE.Vector2(((e.clientX - c.left) / c.width) * 2 - 1, -((e.clientY - c.top) / c.height) * 2 + 1);
    const ray = new THREE.Raycaster();
    ray.setFromCamera(v, this.camera);
    return ray;
  }

  // Plan view: drag a selected element to move the selection in plan. The person's drag is the value.
  _dragStart(e) {
    if (!this.planBox || !this.onMove || !(this.selected || []).length || e.button !== 0 || e.shiftKey) return;
    const ray = this._ray(e);
    const hit = ray.intersectObjects(this.selected, true)[0];
    if (!hit) return;
    const plane = new THREE.Plane(new THREE.Vector3(0, 1, 0), -hit.point.y);
    this.drag = { plane, start: hit.point.clone(), moved: false, homes: this.selected.map((o) => o.position.clone()) };
    this.pan.enabled = false;
    e.stopPropagation();
  }

  _dragMove(e) {
    if (!this.drag) return;
    const p = this._ray(e).ray.intersectPlane(this.drag.plane, new THREE.Vector3());
    if (!p) return;
    const d = p.sub(this.drag.start);
    d.y = 0;
    this.drag.delta = d;
    this.drag.moved = d.length() > 0.01;
    this.selected.forEach((o, i) => o.position.copy(this.drag.homes[i]).add(d));
  }

  _dragEnd() {
    const dr = this.drag;
    this.drag = null;
    this.pan.enabled = !!this.planBox;
    this.selected.forEach((o, i) => o.position.copy(dr.homes[i]));
    if (dr.moved && dr.delta) this.onMove(dr.delta.x * 1000, -dr.delta.z * 1000); // glTF (x, -z) = model (x, y), mm
  }

  // Highlight the selected elements (paths); everything else keeps its colour.
  select(paths) {
    for (const o of this.selected || []) {
      o.userData._selected = false;
      if (o.userData._mat) setMaterial(o, o.userData._mat);
    }
    this.selected = [];
    for (const p of paths || []) {
      const o = this.byPath.get(p);
      if (!o) continue;
      o.userData._selected = true;
      setMaterial(o, MATS.picked);
      this.selected.push(o);
    }
  }

  // Paths of shown elements matching a test on their userData (for "select the same").
  find(test) {
    const out = [];
    for (const [p, o] of this.byPath) if (o.visible && !o.userData._overlay && test(o.userData)) out.push(p);
    return out;
  }

  // Plan centre of the building (model mm), from the elements standing above the below-building items.
  planCentre() {
    const box = new THREE.Box3();
    for (const o of this.byPath.values()) if (!o.userData._below && o.userData._box) box.union(o.userData._box);
    const c = box.getCenter(new THREE.Vector3());
    return [c.x * 1000, -c.z * 1000];
  }

  userData(path) {
    const o = this.byPath.get(path);
    return o ? o.userData : null;
  }

  _inRange(o) {
    if (!this.range || this.rangeMode !== "filter") return true;
    const b = o.userData._box || new THREE.Box3().setFromObject(o);
    return b.min.y >= this.range[0] && b.min.y <= this.range[1];
  }

  // Elements whose top is more than 3 m under the lowest floor slab: in the source as drawn, but not in
  // the building (e.g. layouts parked on a datum level). Counted and shown on request, never dropped.
  markBelow() {
    let floor = Infinity;
    for (const o of this.byPath.values()) {
      if (o.userData["proto:kind"] === "ProtoSlab" && o.userData._box) floor = Math.min(floor, o.userData._box.min.y);
    }
    let n = 0;
    for (const o of this.byPath.values()) {
      o.userData._below = isFinite(floor) && !!o.userData._box && o.userData._box.max.y < floor - 3;
      if (o.userData._below) n++;
    }
    return n;
  }

  setShowBelow(on) {
    this.showBelow = on;
    if (this.root) this._vis();
  }

  _vis() {
    for (const o of this.byPath.values()) o.visible = !o.userData._gone && !this.hiddenTrades.has(o.userData._trade) && this._inRange(o)
      && (this.showBelow || !o.userData._below);
    for (const x of this.state.extra) x.visible = !this.hiddenTrades.has(x.userData._trade) && this._inRange(x);
  }

  setHiddenTrades(set) {
    this.hiddenTrades = new Set(set);
    if (this.root) this._vis();
  }

  // Keep only what lies between two heights (metres, glTF Y); null shows everything. "clip" cuts shapes at
  // the two heights; "filter" keeps whole elements that start between them (a plan: walls seen from above
  // show their full thickness instead of a hollow cut).
  setRange(range, mode = "clip") {
    this.range = range;
    this.rangeMode = mode;
    if (this.root) this._vis();
    this.renderer.clippingPlanes = range && mode === "clip"
      ? [new THREE.Plane(new THREE.Vector3(0, 1, 0), -range[0]), new THREE.Plane(new THREE.Vector3(0, -1, 0), range[1])]
      : [];
  }

  // Plan: look straight down with no perspective; 3D: orbit again.
  setPlan(on) {
    if (!this.root) return;
    this.state.plan = on;
    this._recolour();
    if (!on) {
      this.planBox = null;
      this.camera = this.persp; this.controls = this.orbit;
      this.pan.enabled = false; this.orbit.enabled = true;
      return;
    }
    this.planBox = this.shownBox();
    const c = this.planBox.getCenter(new THREE.Vector3());
    this.ortho.position.set(c.x, this.planBox.max.y + 50, c.z);
    this.ortho.far = this.planBox.max.y - this.planBox.min.y + 200;
    this.pan.target.set(c.x, this.planBox.min.y, c.z);
    this.ortho.lookAt(this.pan.target);
    this.ortho.zoom = 1;
    this._frameOrtho();
    this.camera = this.ortho; this.controls = this.pan;
    this.orbit.enabled = false; this.pan.enabled = true;
  }

  _frameOrtho() {
    const s = this.planBox.getSize(new THREE.Vector3());
    const half = Math.max(s.x / this.aspect, s.z) * 0.55;
    Object.assign(this.ortho, { left: -half * this.aspect, right: half * this.aspect, top: half, bottom: -half });
    this.ortho.updateProjectionMatrix();
  }

  kindOf(path) {
    return this.byPath.get(path)?.userData?.["proto:kind"] || "";
  }
}

export const LEGEND = COLORS;
