import { rng, lerp, clamp, canvas, noise2, fbm } from './util.js';
import { tiles, blot, tint, contours, marble, fern, rosette } from './art.js';

export const U = 1300; // pixels per unit of paper
const HAND = { a: ['La Belle Aurore', 1.12], b: ['Homemade Apple', 0.72], c: ['Nothing You Could Do', 0.9], d: ['Cedarville Cursive', 0.98], type: ['Courier Prime', 0.74], print: ['EB Garamond', 0.98, 'italic '] };
const letter = { fold: 'letter', w: 1, h: 1.4 }, half = { fold: 'half', w: 1, h: 1.34 }, book = { fold: 'book', w: 1.56, h: 1.08 };

// Each entry is one finished design. Nothing here is offered to the person as a setting.
export const NOTES = [
  { id: 'school', name: 'School page', line: 'Blue ruled, with a red margin.', stage: '#5268a8', ...letter, paper: '#fbf9f1', ink: '#1b2a6b', font: 'a' },
  { id: 'graph', name: 'Graph paper', line: 'Fine grid, soft pencil.', stage: '#d5dad9', ...half, paper: '#f7f8f4', ink: '#3b3d42', font: 'c' },
  { id: 'song', name: 'Song sheet', line: 'Your words, set under a melody.', stage: '#8c544c', ...book, paper: '#f5ecd9', ink: '#241a16', font: 'd' },
  { id: 'cotton', name: 'White cotton', line: 'Pressed deep into thick, torn-edge paper.', stage: '#e6e3de', ...letter, paper: '#fdfcfa', ink: '#4a4744', font: 'print', deckle: 1 },
  { id: 'airmail', name: 'Airmail', line: 'Thin blue paper, typed.', stage: '#b9654f', ...letter, paper: '#dbe8f0', ink: '#20304f', font: 'type' },
  { id: 'washi', name: 'Washi', line: 'Long fibres and flecks of gold.', stage: '#667063', ...half, paper: '#f4ecdc', ink: '#231f1c', font: 'b', deckle: 1, foil: 1 },
  { id: 'map', name: 'Survey map', line: 'Contours of a place that does not exist.', stage: '#cdb07a', ...book, paper: '#eef0e2', ink: '#33402f', font: 'c' },
  { id: 'bank', name: 'Banknote', line: 'Engraved line by line.', stage: '#4c6f62', ...letter, paper: '#eaf1e6', ink: '#17392f', font: 'b' },
  { id: 'night', name: 'Night', line: 'Silver on deep blue.', stage: '#b4bfd2', ...half, paper: '#141d3a', ink: '#dfe5ee', font: 'a', foil: 1, metal: [218, 226, 238] },
  { id: 'fern', name: 'Sun print', line: 'A fern, left on blue paper in the sun.', stage: '#dadfe0', ...book, paper: '#12406f', ink: '#174a7c', font: 'd', deckle: 1, rare: 1 },
  { id: 'marble', name: 'Marbled', line: 'Combed by hand, never twice the same.', stage: '#e2d3bd', ...book, paper: '#f8f1e2', ink: '#5a1f22', font: 'a', rare: 1 },
  { id: 'gold', name: 'Gold leaf', line: 'Black paper, real shine.', stage: '#b5a07c', ...letter, paper: '#151413', ink: '#e2b765', font: 'd', foil: 1, metal: [255, 200, 105], rare: 1 },
];

function wrap(g, text, max) { const out = []; for (const para of text.split('\n')) { let l = ''; for (const w of para.split(' ')) { const t = l ? `${l} ${w}` : w; if (g.measureText(t).width > max && l) { out.push(l); l = w; } else l = t; } out.push(l); } return out; }

export function paint(d, seed, text) {
  const r = rng(seed * 31 + 7), W = d.w * U, H = d.h * U, bq = 0.5, { speck, fibre } = tiles(), n = noise2(seed);
  const fa = d.fold === 'letter' ? 0.335 + r() * 0.02 : d.fold === 'half' ? 0.505 : 0.502, fb = d.fold === 'letter' ? 0.29 : 0;
  const along = d.fold === 'book' ? 'x' : 'y';
  const make = (back) => {
    const c = canvas(W, H), g = c.getContext('2d'), b = canvas(W * bq, H * bq), bg = b.getContext('2d');
    bg.scale(bq, bq); g.lineJoin = 'round'; g.lineCap = 'round';
    const m = d.foil ? canvas(W, H) : null, mg = m?.getContext('2d'); if (mg) { mg.fillStyle = 'rgb(0,240,0)'; mg.fillRect(0, 0, W, H); }
    return { c, g, b, bg, m, mg, back };
  };
  const F = make(false), B = make(true);
  // The cover is the part of the back that ends up on top once folded.
  const cover = along === 'y' ? { x: 0, y: H * (1 - fa) + U * 0.03, w: W, h: H * fa - U * 0.03 } : { x: W * (1 - fa) + U * 0.03, y: 0, w: W * fa - U * 0.03, h: H };
  const base = (S, color) => {
    const { g, bg } = S; g.fillStyle = color; g.fillRect(0, 0, W, H);
    const mott = canvas(96, 96), mx = mott.getContext('2d'), md = mx.createImageData(96, 96); for (let i = 0; i < 9216; i++) { const v = fbm(n, (i % 96) / 14, (i / 96) / 14, 4); md.data[i * 4] = md.data[i * 4 + 1] = md.data[i * 4 + 2] = v > 0 ? 255 : 0; md.data[i * 4 + 3] = Math.min(7, Math.abs(v) * 11); } mx.putImageData(md, 0, 0);
    g.drawImage(mott, 0, 0, W, H); g.globalAlpha = 0.55; g.fillStyle = g.createPattern(speck, 'repeat'); g.fillRect(0, 0, W, H); g.globalAlpha = 1;
    bg.fillStyle = bg.createPattern(fibre, 'repeat'); bg.fillRect(0, 0, W, H);
  };
  const foil = (S, draw, rough = 70) => { if (!S.mg) return; S.mg.save(); draw(S.mg, `rgb(0,${rough},255)`); S.mg.restore(); };
  const line = (g, x1, y1, x2, y2) => { g.beginPath(); g.moveTo(x1, y1); g.lineTo(x2, y2); g.stroke(); };
  // Signature of the author, on the cover and again inside.
  const mark = blot(seed), stamp = (S, x, y, s, color, { metal, press, alpha = 1, rot = 0 } = {}) => {
    const put = (g, col, a) => { g.save(); g.translate(x, y); g.rotate(rot); g.globalAlpha = a; g.drawImage(tint(mark, col), -s / 2, -s / 2, s, s); g.restore(); };
    if (color) put(S.g, color, alpha);
    if (!metal && S.mg) put(S.mg, 'rgb(0,240,0)', 1);
    if (metal && S.mg) { put(S.mg, 'rgb(0,72,255)', 1); put(S.bg, 'rgb(140,140,140)', 0.72); }
    if (press) { S.bg.save(); S.bg.shadowBlur = 5; S.bg.shadowColor = press > 0 ? '#fff' : '#000'; put(S.bg, press > 0 ? '#fff' : '#000', Math.abs(press)); S.bg.restore(); }
  };
  const [face, k, style = ''] = HAND[d.font];
  // Writes the secret, choosing the largest size that fits the box.
  const write = (box, { max = 100, min = 26, lh = 1.42, color = d.ink, pitch, y0, metal, press, align = 'left', onLine } = {}) => {
    const g = F.g; let size, lines, step; const typed = d.font === 'type' || d.font === 'print';
    for (size = max; size > min; size -= 2) { g.font = `${style}${size * k}px "${face}"`; step = pitch ? pitch(size) : size * lh; lines = wrap(g, text, box.w); if (lines.length * step <= box.h) break; }
    const start = y0 ? y0(step) : align === 'center' ? box.y + (box.h - lines.length * step) / 2 + step * 0.72 : box.y + step * 0.72;
    const sp = g.measureText(' ').width;
    lines.forEach((l, i) => {
      const y = start + i * step; let x = align === 'center' ? box.x + (box.w - g.measureText(l).width) / 2 : box.x + (typed ? 0 : (r() - 0.35) * size * 0.16); const drift = typed ? 0 : (r() - 0.5) * 0.012, x0 = x; onLine?.(l, x, y, step, size);
      for (const w of l.split(' ')) {
        const yy = y + (x - x0) * drift + (typed ? 0 : (r() - 0.5) * size * 0.035);
        const put = (G, col, a) => { G.save(); G.font = g.font; G.fillStyle = col; G.globalAlpha = a; G.fillText(w, x, yy); G.restore(); };
        put(g, color, typed ? 0.92 : 0.86 + r() * 0.14); if (metal && F.mg) put(F.mg, 'rgb(0,95,255)', 1); if (press) put(F.bg, '#000', press);
        x += g.measureText(w).width + sp;
      }
    });
    return { step, size, end: start + (lines.length - 1) * step };
  };
  const C = { cx: cover.x + cover.w / 2, cy: cover.y + cover.h / 2 }, pad = U * 0.11;
  const right = { x: W * 0.565, y: H * 0.13, w: W * 0.365, h: H * 0.68 };
  const sign = (color, o = {}) => stamp(F, W - U * 0.17, H - U * (d.fold === 'half' ? 0.205 : 0.16), U * 0.19, color, o);
  const seal = Math.min(cover.h, cover.w);

  if (d.id === 'school') {
    const P = U * 0.0565; for (const S of [B, F]) base(S, d.paper);
    const rule = (S, top, x) => { S.g.strokeStyle = 'rgba(92,137,205,.62)'; S.g.lineWidth = 2; for (let y = top; y < H; y += P) line(S.g, 0, y, W, y); S.g.strokeStyle = 'rgba(214,58,72,.7)'; S.g.lineWidth = 2.4; line(S.g, x, 0, x, H); };
    rule(F, U * 0.17, U * 0.15); rule(B, U * 0.05, W - U * 0.15);
    stamp(B, C.cx, C.cy, seal * 0.96, '#1c2f86');
    const lines = Math.floor((H - U * 0.47) / P);
    write({ x: U * 0.185, y: 0, w: W - U * 0.25, h: lines * P }, { max: 96, min: 26, pitch: (s) => (s > 62 ? 2 * P : P), y0: () => U * 0.17 + P * 2 - 5 }); sign('#1c2f86');
  }
  if (d.id === 'graph') {
    const q = U * 0.031; for (const S of [B, F]) { base(S, d.paper); S.g.strokeStyle = 'rgba(70,140,150,.27)'; S.g.lineWidth = 1.6; for (let x = q / 2; x < W; x += q) line(S.g, x, 0, x, H); for (let y = q / 2; y < H; y += q) line(S.g, 0, y, W, y); }
    stamp(B, C.cx, C.cy, seal * 0.86, '#3a3c42', { alpha: 0.9 });
    write({ x: pad, y: pad, w: W - 2 * pad, h: H - U * 0.43 }, { max: 120 }); sign('#3a3c42', { alpha: 0.9 });
  }
  if (d.id === 'song') {
    for (const S of [B, F]) base(S, d.paper);
    const staff = (g, x1, x2, y, s, a = 0.62) => { g.strokeStyle = `rgba(58,38,30,${a})`; g.lineWidth = 1.7; for (let i = 0; i < 5; i++) line(g, x1, y + i * s, x2, y + i * s); };
    const s = U * 0.0125, bar = (g, x, y) => { g.strokeStyle = 'rgba(58,38,30,.7)'; g.lineWidth = 2; line(g, x, y, x, y + 4 * s); };
    let deg = 4; const tune = (x1, x2, y, count) => { const g = F.g; for (let i = 0; i < count; i++) { deg = clamp(deg + Math.round((r() - 0.5) * 5), 0, 8); const x = lerp(x1, x2, (i + 0.5) / count) + (r() - 0.5) * 8, yy = y + 4 * s - deg * s / 2; g.save(); g.translate(x, yy); g.rotate(-0.38); g.beginPath(); g.ellipse(0, 0, s * 0.66, s * 0.46, 0, 0, 7); g.fillStyle = g.strokeStyle = d.ink; g.lineWidth = 3; r() > 0.24 ? g.fill() : g.stroke(); g.restore(); g.strokeStyle = d.ink; g.lineWidth = 2.6; deg < 4 ? line(g, x + s * 0.6, yy, x + s * 0.6, yy - s * 3.3) : line(g, x - s * 0.6, yy, x - s * 0.6, yy + s * 3.3); } };
    // A long secret has no room for music between its lines, so the melody moves to the left page.
    if (text.length > 180) write(right, { max: 104 });
    else write({ x: right.x, y: H * 0.1, w: right.w, h: H * 0.7 }, { max: 104, min: 26, pitch: (z) => s * 4 + z * 1.9, onLine: (l, x, y, step, z) => { const top = y - z * 1.02 - s * 4; staff(F.g, right.x, right.x + right.w, top, s); bar(F.g, right.x, top); bar(F.g, right.x + right.w, top); if (l) tune(right.x + 20, Math.min(right.x + right.w - 12, x + F.g.measureText(l).width + 20), top, l.split(' ').length); } });
    for (let y = H * 0.12; y < H * 0.86; y += s * 11) { staff(F.g, W * 0.07, W * 0.435, y, s, 0.4); if (text.length > 180) tune(W * 0.08, W * 0.43, y, 9); staff(B.g, cover.x + cover.w * 0.12, cover.x + cover.w * 0.88, y, s, 0.55); }
    stamp(B, C.cx, C.cy, seal * 0.86, '#7c2620'); sign('#7c2620');
  }
  if (d.id === 'cotton') {
    for (const S of [B, F]) { base(S, d.paper); }
    const frame = (g, x, y, w, h) => { g.save(); g.strokeStyle = 'rgba(0,0,0,.75)'; g.shadowColor = '#000'; g.shadowBlur = 5; g.lineWidth = 5; g.strokeRect(x, y, w, h); g.restore(); };
    frame(B.bg, cover.x + U * 0.05, cover.y + U * 0.05, cover.w - U * 0.1, cover.h - U * 0.1); frame(F.bg, U * 0.07, U * 0.07, W - U * 0.14, H - U * 0.14);
    stamp(B, C.cx, C.cy, seal * 0.86, 'rgba(90,80,70,.055)', { press: 0.95 });
    write({ x: U * 0.15, y: U * 0.14, w: W - U * 0.3, h: H - U * 0.42 }, { max: 112, lh: 1.3, press: 0.7 }); stamp(F, W / 2, H - U * 0.18, U * 0.15, 'rgba(90,80,70,.05)', { press: 0.95 });
  }
  if (d.id === 'airmail') {
    const edge = (g, x, y, w, h) => { const t = U * 0.02, s = U * 0.036; g.save(); g.beginPath(); g.rect(x, y, w, h); g.rect(x + t, y + t, w - 2 * t, h - 2 * t); g.clip('evenodd'); let i = 0; for (let p = -h; p < w + h; p += s) { g.fillStyle = ['#c23b36', 'rgba(0,0,0,0)', '#274a8f', 'rgba(0,0,0,0)'][i++ % 4]; g.beginPath(); g.moveTo(x + p, y + h); g.lineTo(x + p + s, y + h); g.lineTo(x + p + s + h, y); g.lineTo(x + p + h, y); g.fill(); } g.restore(); };
    for (const S of [B, F]) { base(S, d.paper); const cr = canvas(260, 364), cx = cr.getContext('2d'), cd = cx.createImageData(260, 364); for (let i = 0; i < 260 * 364; i++) { const v = 128 + 150 * Math.abs(n((i % 260) / 26 + 9, (i / 260) / 26)) - 40; cd.data[i * 4] = cd.data[i * 4 + 1] = cd.data[i * 4 + 2] = v; cd.data[i * 4 + 3] = 95; } cx.putImageData(cd, 0, 0); S.bg.drawImage(cr, 0, 0, W, H); }
    edge(B.g, cover.x, cover.y, cover.w, cover.h); edge(F.g, 0, 0, W, H); stamp(B, C.cx, C.cy, seal * 0.88, '#20386f');
    write({ x: U * 0.12, y: U * 0.12, w: W - U * 0.24, h: H - U * 0.38 }, { max: 88, lh: 1.5, press: 0.25 }); sign('#20386f');
  }
  if (d.id === 'washi') {
    for (const S of [B, F]) {
      base(S, d.paper); for (let i = 0; i < 230; i++) { const x = r() * W, y = r() * H, a = r() * 6.28, L = 40 + r() * 190, q = (r() - 0.5) * 150, p = (g) => { g.beginPath(); g.moveTo(x, y); g.bezierCurveTo(x + Math.cos(a) * L * 0.4 + q, y + Math.sin(a) * L * 0.4, x + Math.cos(a) * L * 0.7, y + Math.sin(a) * L * 0.7 + q, x + Math.cos(a) * L, y + Math.sin(a) * L); g.stroke(); }; S.g.lineWidth = 0.8 + r() * 1.8; S.g.strokeStyle = r() > 0.35 ? 'rgba(255,253,246,.75)' : 'rgba(150,118,78,.34)'; p(S.g); S.bg.lineWidth = 3; S.bg.strokeStyle = 'rgba(255,255,255,.4)'; p(S.bg); }
      for (let i = 0; i < 46; i++) { const x = r() * W, y = r() * H, z = 3 + r() ** 3 * 15, pts = Array.from({ length: 5 }, (_, j) => [x + Math.cos(j * 1.257 + r()) * z * (0.5 + r()), y + Math.sin(j * 1.257 + r()) * z * (0.5 + r())]); const p = (g, col) => { g.fillStyle = col; g.beginPath(); pts.forEach((q, j) => g[j ? 'lineTo' : 'moveTo'](...q)); g.fill(); }; p(S.g, '#c8953f'); foil(S, p, 80); }
    }
    stamp(B, C.cx, C.cy, seal * 0.86, '#b8321f'); write({ x: pad * 1.1, y: pad * 1.2, w: W - 2.2 * pad, h: H - U * 0.46 }, { max: 118, lh: 1.5 }); sign('#b8321f');
  }
  if (d.id === 'map') {
    for (const S of [B, F]) { base(S, d.paper); S.g.save(); S.g.globalAlpha = S.back ? 1 : 0.8; contours(S.g, W, H, seed + (S.back ? 1 : 0), { color: 'rgba(150,120,62,.5)', bold: 'rgba(140,104,48,.8)' }); S.g.restore(); }
    const g = F.g; g.fillStyle = d.paper; g.fillRect(W * 0.53, H * 0.07, W * 0.435, H * 0.86); g.strokeStyle = 'rgba(51,64,47,.75)'; g.lineWidth = 2; g.strokeRect(W * 0.53, H * 0.07, W * 0.435, H * 0.86);
    write({ x: W * 0.565, y: H * 0.12, w: W * 0.365, h: H * 0.62 }, { max: 104 }); stamp(F, W * 0.905, H * 0.84, U * 0.13, '#33402f'); stamp(B, C.cx, C.cy, seal * 0.86, '#33402f');
  }
  if (d.id === 'bank') {
    for (const S of [B, F]) base(S, d.paper);
    const waves = (g, x, y, w, h, a) => { g.save(); g.beginPath(); g.rect(x, y, w, h); g.clip(); g.lineWidth = 1.2; for (let i = -8; i < 48; i++) { g.strokeStyle = i % 2 ? `rgba(38,110,86,${a})` : `rgba(176,120,70,${a * 0.8})`; g.beginPath(); for (let q = 0; q <= 160; q++) { const t = q / 160; g[q ? 'lineTo' : 'moveTo'](x + t * w, y + (h * i) / 40 + Math.sin(t * 25 + i * 0.24) * h * 0.05 + Math.sin(t * 9 - i * 0.12) * h * 0.09); } g.stroke(); } g.restore(); };
    const e = U * 0.04; waves(B.g, cover.x + e, cover.y + e, cover.w - 2 * e, cover.h - 2 * e, 0.42); B.g.strokeStyle = '#1d5a47'; B.g.lineWidth = 2.5; B.g.strokeRect(cover.x + e, cover.y + e, cover.w - 2 * e, cover.h - 2 * e);
    B.g.fillStyle = d.paper; B.g.beginPath(); B.g.arc(C.cx, C.cy, seal * 0.4, 0, 7); B.g.fill(); rosette(B.g, C.cx, C.cy, seal * 0.44, seed, 'rgba(23,86,66,.75)', 'rgba(170,108,58,.7)', 1.2, 0.46);
    B.g.fillStyle = d.paper; B.g.beginPath(); B.g.arc(C.cx, C.cy, seal * 0.26, 0, 7); B.g.fill(); stamp(B, C.cx, C.cy, seal * 0.6, '#17392f');
    F.g.strokeStyle = '#1d5a47'; F.g.lineWidth = 2.5; F.g.strokeRect(e, e, W - 2 * e, H - 2 * e); waves(F.g, e, e, W - 2 * e, U * 0.075, 0.5); waves(F.g, e, H - e - U * 0.075, W - 2 * e, U * 0.075, 0.5);
    F.g.globalAlpha = 0.2; rosette(F.g, W / 2, H * 0.52, U * 0.4, seed, 'rgba(23,86,66,.9)', 'rgba(170,108,58,.9)', 1.3, 0.2); F.g.globalAlpha = 1;
    write({ x: U * 0.13, y: U * 0.19, w: W - U * 0.26, h: H - U * 0.56 }, { max: 112, lh: 1.55 }); stamp(F, W / 2, H - U * 0.235, U * 0.15, '#17392f');
  }
  if (d.id === 'night') {
    for (const S of [B, F]) {
      base(S, d.paper); const sky = S.back ? { x: 0, y: cover.y, w: W, h: cover.h } : { x: 0, y: 0, w: W, h: H }, cx = sky.x + sky.w * 0.5, cy = sky.y + sky.h * (S.back ? 0.5 : 0.62);
      S.g.lineWidth = 1.3; S.g.strokeStyle = `rgba(200,214,240,${S.back ? 0.2 : 0.1})`; for (let i = 1; i < 9; i++) { S.g.beginPath(); S.g.arc(cx, cy, U * 0.098 * i, 0, 7); S.g.stroke(); } for (let i = 0; i < 12; i++) { const a = i * Math.PI / 6 + seed; line(S.g, cx + Math.cos(a) * U * 0.196, cy + Math.sin(a) * U * 0.196, cx + Math.cos(a) * U, cy + Math.sin(a) * U); }
      for (let i = 0; i < 330; i++) { const x = r() * W, y = r() * H, z = 0.8 + r() ** 7 * 6.5, p = (g, col) => { g.fillStyle = col; g.beginPath(); g.arc(x, y, z, 0, 7); g.fill(); }; S.g.globalAlpha = S.back ? 0.9 : 0.45; p(S.g, '#e6ecf6'); S.g.globalAlpha = 1; if (z > 2 && S.back) foil(S, p, 60); }
    }
    stamp(B, C.cx, C.cy, seal * 0.86, '#b9c4d6', { metal: 1 }); write({ x: pad, y: pad, w: W - 2 * pad, h: H - U * 0.43 }, { max: 128 }); sign('#b9c4d6', { metal: 1 });
  }
  if (d.id === 'fern') {
    base(B, '#0f3d6d'); base(F, '#f3f3ec'); const g = B.g; const v = g.createRadialGradient(C.cx, C.cy, 10, C.cx, C.cy, H * 0.75); v.addColorStop(0, 'rgba(40,110,170,.30)'); v.addColorStop(1, 'rgba(4,22,52,.42)'); g.fillStyle = v; g.fillRect(0, 0, W, H);
    const lean = (r() > 0.5 ? 1 : -1) * (0.06 + r() * 0.12); g.save(); g.shadowColor = 'rgba(190,222,240,.55)'; g.shadowBlur = 14; g.globalAlpha = 0.93; fern(g, C.cx + lean * U * 0.4, cover.y + H * 0.9, H * 0.8, seed, '#e9f2f3', lean); g.restore();
    const e = canvas(W, H), x = e.getContext('2d'); x.fillStyle = '#12457a'; const L = { x: W * 0.045, y: H * 0.07, w: W * 0.41, h: H * 0.86 }; x.beginPath(); for (let i = 0; i <= 400; i++) { const t = (i / 400) * 4, s = Math.floor(t) % 4, u = t % 1, j = n(i * 0.23, 3) * 11 + n(i * 0.9, 8) * 5; const p = [[L.x + u * L.w, L.y + j], [L.x + L.w + j, L.y + u * L.h], [L.x + L.w - u * L.w, L.y + L.h + j], [L.x + j, L.y + L.h - u * L.h]][s]; x[i ? 'lineTo' : 'moveTo'](...p); } x.fill(); F.g.drawImage(e, 0, 0);
    F.g.save(); F.g.shadowColor = 'rgba(190,222,240,.5)'; F.g.shadowBlur = 10; fern(F.g, W * 0.25 - lean * U * 0.3, H * 0.88, H * 0.69, seed + 5, '#edf3f2', -lean); F.g.restore();
    write(right, { max: 116 }); stamp(F, W * 0.915, H * 0.875, U * 0.14, '#174a7c');
  }
  if (d.id === 'marble') {
    base(B, d.paper); base(F, d.paper); const pals = [['#efe3cb', '#6b1f24', '#1f3a4d', '#c98a35', '#26201f'], ['#eadfca', '#1d4b4a', '#b5472c', '#dba94e', '#1c2633'], ['#f0e2d2', '#30426f', '#a63a45', '#d8b26a', '#231f2a']], pal = pals[(r() * 3) | 0], M = marble(W, H, seed, pal);
    B.g.save(); B.g.globalAlpha = 0.96; B.g.drawImage(M, 0, 0, W, H); B.g.restore();
    const lw = U * 0.44, lh = U * 0.44; B.g.save(); B.g.shadowColor = 'rgba(20,10,5,.45)'; B.g.shadowBlur = 9; B.g.shadowOffsetY = 3; B.g.fillStyle = '#f8f1e2'; B.g.fillRect(C.cx - lw / 2, C.cy - lh / 2, lw, lh); B.g.restore(); B.g.strokeStyle = pal[1]; B.g.lineWidth = 2.4; B.g.strokeRect(C.cx - lw / 2 + 18, C.cy - lh / 2 + 18, lw - 36, lh - 36);
    stamp(B, C.cx, C.cy, lw, pal[1]); F.g.drawImage(M, 0, 0, M.width * 0.49, M.height, 0, 0, W * 0.488, H); write(right, { max: 116, color: pal[1] }); stamp(F, W * 0.915, H * 0.875, U * 0.14, pal[1]);
  }
  if (d.id === 'gold') {
    for (const S of [B, F]) base(S, d.paper); const col = '#e6ba68';
    const rays = (S, x, y, w, h, cx, cy, r0) => { const p = (g, c) => { g.beginPath(); g.rect(x, y, w, h); g.clip(); g.strokeStyle = c; g.lineWidth = 2.2; for (let i = 0; i < 120; i++) { const a = (i / 120) * 6.2832, q = r0 * (i % 2 ? 1.14 : 1); line(g, cx + Math.cos(a) * q, cy + Math.sin(a) * q, cx + Math.cos(a) * U * 1.5, cy + Math.sin(a) * U * 1.5); } }; S.g.save(); p(S.g, col); S.g.restore(); foil(S, p); };
    const fr = (S, x, y, w, h) => { const p = (g, c) => { g.strokeStyle = c; g.lineWidth = 4; g.strokeRect(x, y, w, h); }; p(S.g, col); foil(S, p); }, e = U * 0.038;
    rays(B, cover.x + e, cover.y + e, cover.w - 2 * e, cover.h - 2 * e, C.cx, C.cy, seal * 0.4); fr(B, cover.x + e, cover.y + e, cover.w - 2 * e, cover.h - 2 * e); stamp(B, C.cx, C.cy, seal * 0.86, col, { metal: 1 });
    fr(F, e * 1.4, e * 1.4, W - 2.8 * e, H - 2.8 * e); write({ x: U * 0.13, y: U * 0.13, w: W - U * 0.26, h: H - U * 0.42 }, { max: 118, color: '#ecc67c', metal: 1 }); stamp(F, W / 2, H - U * 0.17, U * 0.17, col, { metal: 1 });
  }

  // Cut the edge: clean with tiny round corners, or torn like handmade paper.
  const cut = canvas(W, H), x = cut.getContext('2d'); x.fillStyle = '#fff'; x.beginPath();
  if (d.deckle) { const m = 9, pts = []; const E = (l, f) => { for (let i = 0; i < l; i += 5) f(i, m + n(i / 75, l) * 6 + n(i / 17, l + 5) * 4 + n(i / 6, l + 9) * 1.6); }; E(W, (i, o) => pts.push([i, o])); E(H, (i, o) => pts.push([W - o, i])); E(W, (i, o) => pts.push([W - i, H - o * 1.1])); E(H, (i, o) => pts.push([o, H - i])); pts.forEach((p, i) => x[i ? 'lineTo' : 'moveTo'](...p)); }
  else x.roundRect(1, 1, W - 2, H - 2, 9);
  x.fill();
  for (const S of [F, B]) { S.g.save(); S.g.globalCompositeOperation = 'destination-in'; if (S.back) { along === 'y' ? (S.g.translate(0, H), S.g.scale(1, -1)) : (S.g.translate(W, 0), S.g.scale(-1, 1)); } S.g.drawImage(cut, 0, 0); S.g.restore(); }
  return { F, B, fa, fb, along, w: d.w, h: d.h };
}
