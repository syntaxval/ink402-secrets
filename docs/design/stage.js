import * as THREE from 'three';
import { rng, lerp, smooth, canvas } from './util.js';
import { paint } from './designs.js';

const BASE = 14; // rows per flat panel
const BEND = 22; // rows per crease
export class Note {
  constructor(design, seed, text, env, aniso = 8) {
    const art = paint(design, seed, text), r = rng(seed); Object.assign(this, { design, seed, text, art }); this.open = 0; this.tilt = (r() - 0.5) * 0.17; this.curl = (r() - 0.5) * 0.02;
    const L = art.along === 'y' ? art.h : art.w; this.L = L; this.X = art.along === 'y' ? art.w : art.h;
    const wa = 0.05, wb = 0.022, stops = [0]; const add = (to, k) => { const a = stops.at(-1); for (let i = 1; i <= k; i++) stops.push(lerp(a, to, i / k)); };
    this.c1 = art.fa * L; add(this.c1 - wa, BASE); this.i1 = stops.length - 1; add(this.c1, BEND); this.j1 = stops.length - 1;
    if (art.fb) { this.c2 = L * (1 - art.fb); add(this.c2, BASE); this.i2 = stops.length - 1; add(this.c2 + wb, BEND); add(L, BASE); } else { this.c2 = L; add(L, BASE); this.i2 = stops.length - 1; }
    this.wa = wa; this.wb = wb; this.s = stops; const cols = 9, N = stops.length; this.cols = cols;
    const mk = (back) => { const g = new THREE.BufferGeometry(), uv = new Float32Array(N * cols * 2); for (let i = 0; i < N; i++) for (let j = 0; j < cols; j++) { const t = stops[i] / L, u = j / (cols - 1), k = (i * cols + j) * 2; const [a, b] = art.along === 'y' ? [u, back ? t : 1 - t] : [back ? 1 - t : t, 1 - u]; uv[k] = a; uv[k + 1] = b; } g.setAttribute('position', this.pos ??= new THREE.BufferAttribute(new Float32Array(N * cols * 3), 3)); g.setAttribute('normal', this.nor ??= new THREE.BufferAttribute(new Float32Array(N * cols * 3), 3)); g.setAttribute('uv', new THREE.BufferAttribute(uv, 2)); g.setIndex(ix); return g; };
    const ix = []; for (let i = 0; i < N - 1; i++) for (let j = 0; j < cols - 1; j++) { const a = i * cols + j, b = a + 1, c = a + cols, d = c + 1; art.along === 'y' ? ix.push(a, c, b, b, c, d) : ix.push(a, b, c, b, d, c); }
    const tex = (c, srgb) => { const t = new THREE.CanvasTexture(c); if (srgb) t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = aniso; return t; };
    this.group = new THREE.Group(); this.inner = new THREE.Group(); this.group.add(this.inner); this.trash = [];
    for (const S of [art.F, art.B]) {
      const m = new THREE.MeshStandardMaterial({ map: tex(S.c, true), bumpMap: tex(S.b), bumpScale: design.id === 'cotton' ? 3.2 : 1.5, roughness: 1, metalness: 0, side: S.back ? THREE.BackSide : THREE.FrontSide, shadowSide: THREE.DoubleSide, alphaTest: 0.5, alphaToCoverage: true });
      if (S.m) { m.roughnessMap = m.metalnessMap = tex(S.m); m.metalness = 1; m.envMap = env; m.envMapIntensity = 1; m.onBeforeCompile = (p) => { p.fragmentShader = p.fragmentShader.replace('#include <lights_fragment_maps>', 'vec3 plain = irradiance;\n#include <lights_fragment_maps>\nirradiance = plain; radiance *= metalnessFactor;'); }; }
      const mesh = new THREE.Mesh(mk(S.back), m); mesh.castShadow = !S.back; mesh.receiveShadow = true; mesh.frustumCulled = false; this.inner.add(mesh); this.trash.push(mesh.geometry, m, m.map, m.bumpMap, m.roughnessMap);
    }
    this.pose(0);
  }
  // Lays the sheet along a curve, so paper bends at the crease and never stretches.
  pose(o) {
    this.open = o; const { s, cols, L, X, i2, c1, c2, wa, wb } = this, P = this.pos.array, Q = this.nor.array, y = this.art.along === 'y';
    const A = lerp(this.art.fb ? 3.1 : 3.11, 0.2, smooth(0, 0.78, o)), B = lerp(3.12, 0.26, smooth(0.28, 1, o)), mid = (c1 + c2) / 2;
    const put = (i, e, z, nx, nz) => { for (let j = 0; j < cols; j++) { const v = (j / (cols - 1) - 0.5) * X, k = (i * cols + j) * 3, px = y ? v : e, py = y ? -e : -v; P[k] = px; P[k + 1] = py; P[k + 2] = z + 0.004 + (px * px * 0.03 + this.curl * px * py + 0.004) ; Q[k] = y ? 0 : nx; Q[k + 1] = y ? -nx : 0; Q[k + 2] = nz; } };
    for (let i = this.j1; i <= i2; i++) put(i, s[i] - mid, 0, 0, 1);
    const run = (from, dir, w, ang, start) => { let e = start - mid, z = 0, a = 0, prev = 0; for (let i = from + dir; i >= 0 && i < s.length; i += dir) { const d = Math.abs(s[i] - start), ds = d - prev, na = Math.min(1, d / w) * ang + (d > w ? (d - w) * -0.05 * (1 - o) : 0), m = (a + na) / 2; e += dir * Math.cos(m) * ds; z += Math.sin(m) * ds; put(i, e, z, -dir * Math.sin(na), Math.cos(na)); a = na; prev = d; } };
    run(this.j1, -1, wa, A, c1); if (this.art.fb) run(i2, 1, wb, B, c2);
    this.pos.needsUpdate = this.nor.needsUpdate = true;
    // Keep whatever is visible centred. On a narrow screen, stay on the written page of a book.
    const near = this.near && !y, shift = near ? 0 : (mid - L / 2) * smooth(0, 1, o), f = -0.012 * (1 - o); this.inner.position.set(y ? 0 : shift + f, y ? -shift + f : 0, 0);
    const span = near ? c2 - c1 + 0.03 : lerp(c2 - c1 + 0.03, L, smooth(0, 0.85, o)); this.size = y ? [X, span] : [span, X];
  }
  dispose() { for (const t of this.trash) t?.dispose(); }
}

export class Stage {
  constructor(el, { preserve = false, shadow = 1024 } = {}) {
    const R = (this.r = new THREE.WebGLRenderer({ canvas: el, antialias: true, preserveDrawingBuffer: preserve })); R.shadowMap.enabled = true; R.shadowMap.type = THREE.PCFShadowMap; R.toneMapping = THREE.NoToneMapping;
    const S = (this.scene = new THREE.Scene()); this.cam = new THREE.PerspectiveCamera(22, 1, 0.1, 40);
    const pm = new THREE.PMREMGenerator(R), room = new THREE.Scene(); room.background = new THREE.Color(0.2, 0.2, 0.2);
    // A photo studio for the foil to reflect: soft panels in a dim room.
    for (const [x, y, z, w, h, k] of [[-3, 4, 5, 5, 3, 2.6], [4, -1, 5, 1.6, 6, 1.5], [0, -5, 4, 6, 1.4, 0.8], [0.6, 0.5, 7, 2.4, 0.9, 1.2]]) { const p = new THREE.Mesh(new THREE.PlaneGeometry(w, h), new THREE.MeshBasicMaterial({ color: new THREE.Color(k, k, k), side: THREE.DoubleSide })); p.position.set(x, y, z); p.lookAt(0, 0, 0); room.add(p); }
    this.env = pm.fromScene(room, 0.02).texture;
    S.add(new THREE.HemisphereLight('#ffffff', '#f4f6ff', 0.95)); const K = 8;
    // Eight nearby lights act as one soft window, so shadows blur with distance.
    for (let i = 0; i < K; i++) { const a = i * 2.4, q = 0.38 * Math.sqrt((i + 0.5) / K), l = new THREE.DirectionalLight('#fffaf2', 3.05 / K); l.position.set(-1.75 + Math.cos(a) * q * 2, 2.1 + Math.sin(a) * q * 2, 3.1); l.castShadow = true; l.shadow.mapSize.set(shadow, shadow); const c = l.shadow.camera; c.left = c.bottom = -1.5; c.right = c.top = 1.5; c.near = 0.5; c.far = 8; l.shadow.bias = -0.0022; l.shadow.normalBias = 0.012; l.shadow.radius = 5; S.add(l); }
    const g = canvas(1024, 1024), x = g.getContext('2d'), v = x.createRadialGradient(440, 420, 10, 512, 512, 680); v.addColorStop(0, '#fff'); v.addColorStop(1, '#c4c4c4'); x.fillStyle = v; x.fillRect(0, 0, 1024, 1024); { const D = x.getImageData(0, 0, 1024, 1024), r = rng(3); for (let i = 0; i < D.data.length; i += 4) { const k = (r() - 0.5) * 5; D.data[i] += k; D.data[i + 1] += k; D.data[i + 2] += k; } x.putImageData(D, 0, 0); } const t = new THREE.CanvasTexture(g); t.colorSpace = THREE.SRGBColorSpace;
    this.floor = new THREE.Mesh(new THREE.PlaneGeometry(9, 9), new THREE.MeshLambertMaterial({ map: t, dithering: true })); this.floor.receiveShadow = true; S.add(this.floor);
    this.root = new THREE.Group(); S.add(this.root); this.color = new THREE.Color(); this.min = 2.1; this.insets = { top: 0.06, bottom: 0.06, side: 0.08 };
  }
  size(w, h, dpr) { this.r.setPixelRatio(dpr); this.r.setSize(w, h, false); this.cam.aspect = w / h; this.cam.updateProjectionMatrix(); }
  frame([w, h]) {
    const t = Math.tan((this.cam.fov * Math.PI) / 360), I = this.insets, fh = 1 - I.top - I.bottom, d = Math.max(h / (2 * t * fh), w / (2 * t * this.cam.aspect * (1 - 2 * I.side)), this.min), up = (I.top - I.bottom) * d * t;
    this.cam.position.set(0, -0.2 * d + up, d * 0.98); this.cam.lookAt(0, up, 0);
  }
  render(size) { this.frame(size); this.floor.material.color.copy(this.color); this.r.render(this.scene, this.cam); }
}
