import { rng, lerp, clamp, smooth, canvas, hex, noise2, fbm } from './util.js';

const T = 512;
function tile(fn) { const c = canvas(T, T), x = c.getContext('2d'), d = x.createImageData(T, T); fn(d.data); x.putImageData(d, 0, 0); return c; }
let _tiles;
// Shared paper textures: colour speckle, and fibre height.
export function tiles() {
  if (_tiles) return _tiles;
  const r = rng(5);
  const speck = tile((d) => { for (let i = 0; i < T * T; i++) { const v = r(); d[i * 4] = d[i * 4 + 1] = d[i * 4 + 2] = v > 0.5 ? 255 : 0; d[i * 4 + 3] = Math.abs(v - 0.5) * 34; } });
  const fibre = canvas(T, T), f = fibre.getContext('2d');
  f.fillStyle = 'rgb(128,128,128)'; f.fillRect(0, 0, T, T);
  for (let i = 0; i < 9000; i++) {
    const x = r() * T, y = r() * T, a = r() * 6.283, l = 5 + r() * 16, b = a + (r() - 0.5) * 1.4;
    f.strokeStyle = r() > 0.5 ? 'rgba(255,255,255,.12)' : 'rgba(0,0,0,.12)'; f.lineWidth = 0.7 + r() * 1.5;
    for (const ox of [-T, 0, T]) for (const oy of [-T, 0, T]) {
      if (x + ox < -30 || x + ox > T + 30 || y + oy < -30 || y + oy > T + 30) continue;
      f.beginPath(); f.moveTo(x + ox, y + oy); f.quadraticCurveTo(x + ox + Math.cos(a) * l, y + oy + Math.sin(a) * l, x + ox + Math.cos(b) * l * 2, y + oy + Math.sin(b) * l * 2); f.stroke();
    }
  }
  return (_tiles = { speck, fibre });
}

// The author's mark: ink on a sheet folded twice, so it mirrors both ways. Returns an alpha mask.
export function blot(seed, N = 640) {
  const r = rng(seed * 7919 + 13), n = noise2(seed + 99), H = N / 2, f = new Float32Array(H * H), B = [];
  // Coordinates are distances from the centre, 0 to 0.5.
  const hole = r() > 0.45, core = 0.035 + r() * 0.035; if (!hole) B.push([0, 0, core]);
  const arms = 3 + ((r() * 3) | 0), first = r() > 0.5 ? 0 : 0.5;
  for (let i = 0; i < arms; i++) {
    let a = clamp(((i + first) / (arms - 1 + first * 2)) * 1.571 + (r() - 0.5) * 0.24, 0, 1.571), q0 = hole ? 0.07 + r() * 0.03 : 0.02, x = Math.cos(a) * q0, y = Math.sin(a) * q0;
    const L = 0.12 + r() * 0.2, turn = (r() - 0.5) * 0.22, w = 0.02 + r() * 0.021, bulge = 0.3 + r() * 0.5;
    for (let k = 0; k <= 14; k++) { const u = k / 14; B.push([Math.abs(x), Math.abs(y), w * (0.5 + 0.75 * Math.exp(-(((u - bulge) / 0.24) ** 2))) * (0.92 + r() * 0.16), 0.55]); a += turn * u; x += Math.cos(a) * L / 14; y += Math.sin(a) * L / 14; }
    B.push([Math.abs(x), Math.abs(y), w * (0.45 + r() * 0.4), 0.8]);
    for (let k = 0, q = 0.022; k < 3; k++) { q += 0.018 + r() * 0.024; B.push([Math.abs(x + Math.cos(a) * q), Math.abs(y + Math.sin(a) * q), (0.0095 - k * 0.0024) * (0.7 + r() * 0.5), 1.1]); }
  }
  for (let i = 0; i < 6; i++) { const a = r() * 1.571, q = 0.17 + r() * 0.24; B.push([Math.cos(a) * q, Math.sin(a) * q, 0.003 + r() ** 3 * 0.008, 1.1]); }
  for (const [x, y, s, amp = 1] of B) {
    const R = s * 3.2 * N, k = 1 / (2 * s * s * N * N);
    for (const sx of [1, -1]) for (const sy of [1, -1]) { const cx = x * N * sx, cy = y * N * sy; if ((sx < 0 && x === 0) || (sy < 0 && y === 0)) continue; for (let j = Math.max(0, cy - R) | 0; j < Math.min(H, cy + R); j++) for (let i = Math.max(0, cx - R) | 0; i < Math.min(H, cx + R); i++) f[j * H + i] += amp * Math.exp(-((i - cx) ** 2 + (j - cy) ** 2) * k); }
  }
  const at = (x, y) => { x = clamp(Math.abs(x), 0, H - 1.01); y = clamp(Math.abs(y), 0, H - 1.01); const i = x | 0, j = y | 0, u = x - i, v = y - j, p = j * H + i; return lerp(lerp(f[p], f[p + 1], u), lerp(f[p + H], f[p + H + 1], u), v); };
  const c = canvas(N, N), g = c.getContext('2d'), d = g.createImageData(N, N), D = d.data;
  for (let j = 0; j < N; j++) for (let i = 0; i < N; i++) {
    const x = i - H + 0.5, y = j - H + 0.5, mx = Math.abs(x) / N, my = Math.abs(y) / N, rx = i / N, ry = j / N;
    const v = at(Math.abs(x) + n(mx * 9, my * 9) * N * 0.013 + n(rx * 42, ry * 42) * N * 0.0022, Math.abs(y) + n(mx * 9 + 50, my * 9) * N * 0.013 + n(rx * 42, ry * 42 + 90) * N * 0.0022), e = smooth(0.485, 0.525, v);
    if (!e) continue; const p = (j * N + i) * 4; D[p] = D[p + 1] = D[p + 2] = 255; D[p + 3] = 255 * e * clamp(0.85 + (1 - smooth(0.52, 0.74, v)) * 0.15 + fbm(n, rx * 7 + 20, ry * 7, 3) * 0.12, 0.6, 1);
  }
  g.putImageData(d, 0, 0); return c;
}
export function tint(mask, color) { const c = canvas(mask.width, mask.height), g = c.getContext('2d'); g.drawImage(mask, 0, 0); g.globalCompositeOperation = 'source-in'; g.fillStyle = color; g.fillRect(0, 0, c.width, c.height); return c; }

// Contour lines of a smooth height field.
export function contours(g, w, h, seed, { step = 0.085, scale = 2.6, color, bold, lw = 1.5 }) {
  const n = noise2(seed), nx = 200, ny = Math.round((nx * h) / w), q = w / nx, F = [];
  for (let j = 0; j <= ny; j++) for (let i = 0; i <= nx; i++) F.push(fbm(n, (i / nx) * scale * (w / 1300) + 3, (j / nx) * scale * (w / 1300) + 9, 3));
  g.lineCap = 'round';
  for (let L = -12; L <= 12; L++) {
    const v = L * step + 0.013, P = new Path2D();
    for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
      const a = F[j * (nx + 1) + i] - v, b = F[j * (nx + 1) + i + 1] - v, c = F[(j + 1) * (nx + 1) + i + 1] - v, d = F[(j + 1) * (nx + 1) + i] - v, pts = [];
      if (a * b < 0) pts.push([i + a / (a - b), j]); if (b * c < 0) pts.push([i + 1, j + b / (b - c)]);
      if (d * c < 0) pts.push([i + d / (d - c), j + 1]); if (a * d < 0) pts.push([i, j + a / (a - d)]);
      for (let k = 0; k + 1 < pts.length; k += 2) { P.moveTo(pts[k][0] * q, pts[k][1] * q); P.lineTo(pts[k + 1][0] * q, pts[k + 1][1] * q); }
    }
    const b = L % 4 === 0; g.strokeStyle = b ? bold : color; g.lineWidth = b ? lw * 1.7 : lw; g.stroke(P);
  }
}

// Combed marbling: bands of pigment pulled through by a comb.
export function marble(w, h, seed, pal) {
  const q = 2, W = Math.round(w / q), H = Math.round(h / q), c = canvas(W, H), g = c.getContext('2d'), d = g.createImageData(W, H), D = d.data, n = noise2(seed), r = rng(seed);
  const P = pal.map(hex), seq = Array.from({ length: 64 }, (_, i) => P[i % 2 ? 1 + ((r() * (P.length - 1)) | 0) : (r() > 0.45 ? 0 : 1 + ((r() * (P.length - 1)) | 0))]), wid = [0]; for (let i = 0; i < 64; i++) wid.push(wid[i] + 0.35 + r() * 1.1);
  const tot = wid[64], U = 1300 / q, look = new Uint8Array(4096); for (let i = 0, k = 0; i < 4096; i++) { while (wid[k + 1] < (i / 4096) * tot) k++; look[i] = k; }
  for (let j = 0; j < H; j++) for (let i = 0; i < W; i++) {
    const x = i / U, y = j / U, wx = x + n(x * 2.2, y * 2.2) * 0.035, wy = y + n(x * 2.2 + 40, y * 2.2) * 0.05;
    const comb = Math.abs(Math.sin(wx * 26)) ** 0.55, back = Math.abs(Math.cos(wx * 26)) ** 5;
    let v = wy * 19 + comb * 3.1 - back * 1.1 + n(wx * 7, wy * 7 + 80) * 1.3 + n(wx * 24, wy * 9) * 0.22;
    v = (((v % tot) + tot) % tot) / tot * 4096; const k = look[v | 0], a = seq[k], e = look[(v + 5) & 4095], b = seq[e];
    const s = 1 + n(x * 60, y * 60) * 0.035, p = (j * W + i) * 4;
    for (let z = 0; z < 3; z++) D[p + z] = (e !== k ? (a[z] + b[z]) / 2 : a[z]) * s; D[p + 3] = 255;
  }
  g.putImageData(d, 0, 0); return c;
}

// A pressed fern, as a sun print would leave it.
export function fern(g, x, y, len, seed, color, lean = 0.1) {
  const r = rng(seed); g.save(); g.fillStyle = g.strokeStyle = color; g.lineCap = 'round';
  const leaf = (px, py, a, L, w) => { g.beginPath(); g.moveTo(px, py); const c = Math.cos(a), s = Math.sin(a); g.bezierCurveTo(px + c * L * 0.3 - s * w, py + s * L * 0.3 + c * w, px + c * L * 0.75 - s * w * 0.6, py + s * L * 0.75 + c * w * 0.6, px + c * L, py + s * L); g.bezierCurveTo(px + c * L * 0.75 + s * w * 0.6, py + s * L * 0.75 - c * w * 0.6, px + c * L * 0.3 + s * w, py + s * L * 0.3 - c * w, px, py); g.fill(); };
  let px = x, py = y, a = -Math.PI / 2 - lean; const N = 23;
  for (let i = 0; i < N; i++) {
    const t = i / N, st = (len / N) * lerp(1.45, 0.6, t), nx = px + Math.cos(a) * st, ny = py + Math.sin(a) * st;
    g.lineWidth = lerp(len * 0.009, len * 0.002, t); g.beginPath(); g.moveTo(px, py); g.lineTo(nx, ny); g.stroke();
    px = nx; py = ny; a += lean * 0.085 + 0.012 * t;
    if (t < 0.1) continue;
    const f = (t - 0.1) / 0.9, L = len * 0.35 * smooth(-0.16, 0.2, f) * (1 - f) ** 0.8 + len * 0.012;
    for (const s of [-1, 1]) {
      let qx = px, qy = py, b = a + s * lerp(1.32, 0.72, t) + (r() - 0.5) * 0.09; const M = Math.max(4, Math.round(L / (len * 0.0148)));
      for (let k = 0; k < M; k++) { const u = k / M, d = L / M, ox = qx, oy = qy; qx += Math.cos(b) * d; qy += Math.sin(b) * d; b -= s * 0.02; g.lineWidth = Math.max(0.8, len * 0.0028 * (1 - u)); g.beginPath(); g.moveTo(ox, oy); g.lineTo(qx, qy); g.stroke(); const l = Math.min(L * 0.3, st * 0.6) * (1 - u * 0.82); leaf(qx, qy, b - 1.05, l, l * 0.27); leaf(qx, qy, b + 1.05, l, l * 0.27); }
    }
  }
  g.restore();
}

// Engraved line rosette, like the ones on banknotes.
export function rosette(g, x, y, R, seed, c1, c2, lw = 1.2, inner = 0.3) {
  const r = rng(seed), petals = 8 + 2 * ((r() * 5) | 0), k2 = petals * 2 + 3;
  const ring = (a, b, amp, n, K, col) => { g.strokeStyle = col; g.lineWidth = lw; for (let k = 0; k < K; k++) { const ph = (k / K) * 6.2832; g.beginPath(); for (let i = 0; i <= 900; i++) { const t = (i / 900) * 6.2832, m = (a + b) / 2 + ((b - a) / 2) * Math.sin(n * t + ph) * (1 - amp + amp * Math.cos(petals * t)); g[i ? 'lineTo' : 'moveTo'](x + Math.cos(t) * m * R, y + Math.sin(t) * m * R); } g.closePath(); g.stroke(); } };
  ring(0.72, 1, 0.5, petals * 3, 12, c1); ring(0.5, 0.8, 0.35, k2, 14, c2); ring(inner, 0.56, 0.4, petals * 2, 12, c1);
}
