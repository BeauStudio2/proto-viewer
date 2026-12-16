// Three.js scene: draws Proto's preview.glb and applies Proto's live delta (proto-live-delta/0).
import * as THREE from "../vendor/three/three.module.js";
import { GLTFLoader } from "../vendor/three/addons/loaders/GLTFLoader.js";
import { OrbitControls } from "../vendor/three/addons/controls/OrbitControls.js";

const COLORS = { base: 0xc9ccd1, moved: 0x2f6fde, replaced: 0xe8892b, added: 0x2fae5a, picked: 0xf2d22e };

function mat(color, ghost = false) {
  return new THREE.MeshStandardMaterial({ color, flatShading: true, roughness: 0.85, metalness: 0,
    transparent: ghost, opacity: ghost ? 0.12 : 1, depthWrite: !ghost, side: THREE.DoubleSide });
}

const MATS = {
  base: mat(COLORS.base), ghost: mat(COLORS.base, true), moved: mat(COLORS.moved),
  replaced: mat(COLORS.replaced), added: mat(COLORS.added), picked: mat(COLORS.picked),
};

function elementOf(obj) {
  for (let o = obj; o; o = o.parent) {
    if (o.userData && o.userData["proto:element"]) return o;
  }
  return null;
}

function setMaterial(obj, m) {
  obj.traverse((o) => { if (o.isMesh) o.material = m; });
}

export class ModelView {
  constructor(canvas, onPick) {
    this.renderer = new THREE.WebGLRenderer({ canvas, antialias: true, logarithmicDepthBuffer: true });
    this.renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
    this.scene = new THREE.Scene();
    this.scene.background = new THREE.Color(0xf4f5f7);
    this.camera = new THREE.PerspectiveCamera(40, 1, 0.1, 5000);
    this.controls = new OrbitControls(this.camera, canvas);
    this.controls.enableDamping = true;
    this.scene.add(new THREE.HemisphereLight(0xffffff, 0x8a8f99, 2.2));
    const sun = new THREE.DirectionalLight(0xffffff, 1.6);
    sun.position.set(-1, 2, 1.5);
    this.scene.add(sun);
    this.byPath = new Map();
    this.state = { touched: new Set(), extra: [], ghost: false, picked: null };
    this.onPick = onPick;
    this._resize();
    new ResizeObserver(() => this._resize()).observe(canvas);
    let down = null;
    canvas.addEventListener("pointerdown", (e) => { down = [e.clientX, e.clientY]; });
    canvas.addEventListener("pointerup", (e) => {
      if (down && Math.hypot(e.clientX - down[0], e.clientY - down[1]) < 4) this._pick(e);
    });
    const loop = () => { this.controls.update(); this.renderer.render(this.scene, this.camera); requestAnimationFrame(loop); };
    loop();
  }

  _resize() {
    const c = this.renderer.domElement;
    const w = c.clientWidth || 800, h = c.clientHeight || 600;
    this.renderer.setSize(w, h, false);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
  }

  parse(buffer) {
    return new Promise((res, rej) => new GLTFLoader().parse(buffer, "", res, rej));
  }

  async load(buffer) {
    if (this.root) this.scene.remove(this.root);
    const gltf = await this.parse(buffer);
    this.root = gltf.scene;
    this.byPath.clear();
    this.state = { touched: new Set(), extra: [], ghost: this.state.ghost, picked: null };
    this.root.traverse((o) => {
      if (o.isMesh && !o.geometry.attributes.normal) o.geometry.computeVertexNormals();
      const p = o.userData && o.userData["proto:element"];
      if (p && !this.byPath.has(p)) {
        this.byPath.set(p, o);
        o.userData._home = o.position.clone();
      }
    });
    for (const o of this.byPath.values()) setMaterial(o, this.state.ghost ? MATS.ghost : MATS.base);
    this.scene.add(this.root);
    this.fit();
    return { elements: this.byPath.size, meta: gltf.asset?.extras || gltf.parser?.json?.asset?.extras || {} };
  }

  fit() {
    const box = new THREE.Box3().setFromObject(this.root);
    const size = box.getSize(new THREE.Vector3()), centre = box.getCenter(new THREE.Vector3());
    const r = size.length() / 2;
    this.camera.near = r / 500;
    this.camera.far = r * 20;
    this.camera.position.copy(centre).add(new THREE.Vector3(r * 1.3, r * 0.7, r * 1.6));
    this.camera.updateProjectionMatrix();
    this.controls.target.copy(centre);
  }

  baseMaterial() {
    return this.state.ghost ? MATS.ghost : MATS.base;
  }

  setGhost(on) {
    this.state.ghost = on;
    for (const [p, o] of this.byPath) if (!this.state.touched.has(p)) setMaterial(o, this.baseMaterial());
  }

  // Put back everything the last delta touched.
  reset() {
    for (const p of this.state.touched) {
      const o = this.byPath.get(p);
      if (!o) continue;
      o.position.copy(o.userData._home);
      o.visible = true;
      setMaterial(o, this.baseMaterial());
    }
    for (const x of this.state.extra) x.parent?.remove(x);
    this.state.touched = new Set();
    this.state.extra = [];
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
        setMaterial(o, MATS.moved);
        this.state.touched.add(p);
      } else if (op.op === "replace" || op.op === "add") {
        const n = fresh.get(p);
        if (o) { o.visible = false; this.state.touched.add(p); }
        if (!n) { missing.push(p); continue; }
        n.updateMatrixWorld(true);
        const copy = n.clone();
        copy.applyMatrix4(n.parent ? n.parent.matrixWorld : new THREE.Matrix4());
        copy.userData = { ...n.userData, _sketch: op.op };
        setMaterial(copy, op.op === "add" ? MATS.added : MATS.replaced);
        this.root.add(copy);
        this.state.extra.push(copy);
      } else if (op.op === "remove") {
        if (o) { o.visible = false; this.state.touched.add(p); }
      }
    }
    return { missing };
  }

  _pick(e) {
    const c = this.renderer.domElement.getBoundingClientRect();
    const v = new THREE.Vector2(((e.clientX - c.left) / c.width) * 2 - 1, -((e.clientY - c.top) / c.height) * 2 + 1);
    const ray = new THREE.Raycaster();
    ray.setFromCamera(v, this.camera);
    const hits = ray.intersectObject(this.root, true).filter((h) => h.object.visible && h.object.material !== MATS.ghost);
    const el = hits.length ? elementOf(hits[0].object) : null;
    if (this.state.picked) {
      const { obj, mats } = this.state.picked;
      let i = 0;
      obj.traverse((o) => { if (o.isMesh) o.material = mats[i++]; });
    }
    this.state.picked = null;
    if (el) {
      const mats = [];
      el.traverse((o) => { if (o.isMesh) mats.push(o.material); });
      this.state.picked = { obj: el, mats };
      setMaterial(el, MATS.picked);
    }
    this.onPick(el ? { ...el.userData } : null);
  }

  kindOf(path) {
    return this.byPath.get(path)?.userData?.["proto:kind"] || "";
  }
}

export const LEGEND = COLORS;
