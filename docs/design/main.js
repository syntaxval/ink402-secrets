import { NOTES } from './designs.js';
import { Note, Stage } from './stage.js';
import { rng, lerp, clamp } from './util.js';
import * as THREE from 'three';

const TEXTS = [
  'I tell everyone I quit the piano because I got busy. I quit because my sister was better, and I never told her I still practise at night.',
  'I have been the anonymous tooth fairy for my whole street since 2011.',
  'The recipe my family is famous for is from the back of a packet. My grandmother made me promise. I am the last one who knows.',
  'I kept the letter.',
  'Every year I buy myself flowers from a stranger, sign a different name, and act surprised at my desk. This year someone asked who he was, and I heard myself describe a whole person. Tall. Bad at cooking. Laughs before the joke is finished. I have started to miss him.',
  'I voted against my own idea, and it was the right call.',
  'There is a bench by the river with a loose board. I have left a note there every spring for nine years. Last week, somebody wrote back.',
];
const $ = (s) => document.querySelector(s), reduce = matchMedia('(prefers-reduced-motion: reduce)').matches, q = new URLSearchParams(location.search);
const ease = (t) => (t < 0.5 ? 4 * t ** 3 : 1 - (-2 * t + 2) ** 3 / 2), out = (t) => 1 - (1 - t) ** 4;
const light = (c) => { const [r, g, b] = [1, 3, 5].map((i) => parseInt(c.slice(i, i + 2), 16)); return r * 0.3 + g * 0.59 + b * 0.11 > 140; };
let seed = Number(q.get('seed')) || (Date.now() % 100000), bag = [], recent = -1;
const pick = () => { const r = Math.random(); const rare = NOTES.filter((n) => n.rare), common = NOTES.filter((n) => !n.rare); if (r < 0.05) return rare[(Math.random() * rare.length) | 0]; if (!bag.length) { bag = [...common].sort(() => Math.random() - 0.5); if (bag.at(-1).id === recent) bag.reverse(); } const d = bag.pop(); recent = d.id; return d; };
const long = q.has('long') ? (TEXTS[4] + ' ' + TEXTS[0] + ' ' + TEXTS[6] + ' ' + TEXTS[2]) : ''; const textFor = (s) => long || TEXTS[s % TEXTS.length];

async function start() {
  await Promise.all(['La Belle Aurore', 'Homemade Apple', 'Nothing You Could Do', 'Cedarville Cursive', 'Courier Prime'].map((f) => document.fonts.load(`40px "${f}"`)).concat(document.fonts.load('italic 40px "EB Garamond"')));
  const el = $('#stage'), stage = new Stage(el), aniso = stage.r.capabilities.getMaxAnisotropy();
  const make = (d, s = seed++) => new Note(d, s, textFor(s), stage.env, aniso);
  let cur, next, busy = false, px = 0, py = 0, tx = 0, ty = 0, dirty = true, anims = new Set();
  const resize = () => { const w = innerWidth, h = $('#hero').clientHeight; const m = w < 640; stage.insets = { top: m ? 0.09 : 0.07, bottom: m ? 0.27 : 0.2, side: m ? 0.075 : 0.1 }; stage.min = m ? 2.1 : 4.1; stage.size(w, h, Math.min(devicePixelRatio, 2)); dirty = true; };
  const animate = (ms, fn) => new Promise((done) => { if (reduce) { fn(1); dirty = true; return done(); } const t0 = performance.now(), a = (now) => { const t = clamp((now - t0) / ms); fn(t); dirty = true; if (t === 1) { anims.delete(a); done(); } }; anims.add(a); });
  const label = () => { const d = cur.design; $('#name').textContent = d.name; $('#line').textContent = d.line; $('#rare').hidden = !d.rare; document.body.classList.toggle('dark', !light(d.stage)); document.documentElement.style.background = d.stage; $('meta[name=theme-color]').content = d.stage; flip(); };
  const flip = () => { const o = cur.open > 0.5; $('#open').textContent = o ? 'Fold it' : 'Open it'; $('#read').textContent = o ? cur.text : ''; };
  const show = (n) => { cur = n; stage.root.add(n.group); n.group.rotation.z = n.tilt; stage.color.set(n.design.stage); label(); };
  const toggle = async () => { if (busy) return; busy = true; const n = cur, a = n.open, b = a > 0.5 ? 0 : 1; await animate(1250, (t) => { const e = ease(t); n.pose(lerp(a, b, e)); n.group.rotation.z = lerp(n.tilt, n.tilt * 0.12, lerp(a, b, e)); }); busy = false; flip(); };
  const deal = async (d, s) => {
    if (busy) return; busy = true; const old = cur, n = d ? make(d, s) : next ?? make(pick()); if (!d) next = null;
    const from = stage.color.clone(), to = new THREE.Color(n.design.stage), W = 2.6 * Math.max(1, stage.cam.aspect), a = n.tilt; stage.root.add(n.group); n.group.position.x = W; cur = n; label(); const s0 = old.size.slice(), side = old.group.rotation.z; const n0 = n.size.slice();
    await animate(1000, (t) => { const o = ease(clamp(t * 1.35)), i = out(clamp((t - 0.16) / 0.84)); old.group.position.x = -W * o; old.group.rotation.z = side + 0.35 * o; n.group.position.x = W * (1 - i); n.group.position.z = 0.25 * (1 - i); n.group.rotation.z = a - 0.5 * (1 - i); stage.color.copy(from).lerp(to, ease(clamp(t * 1.2))); blend = [lerp(s0[0], n0[0], ease(t)), lerp(s0[1], n0[1], ease(t))]; });
    blend = null; stage.root.remove(old.group); old.dispose(); busy = false; dirty = true; setTimeout(() => { next ??= make(pick()); }, 60);
  };
  let blend = null;
  const loop = (now) => { for (const a of [...anims]) a(now); px += (tx - px) * 0.07; py += (ty - py) * 0.07; if (Math.abs(tx - px) + Math.abs(ty - py) > 0.0015) dirty = true; if (dirty && scrollY < innerHeight) { stage.root.rotation.set(py * 0.09, px * 0.11, 0); stage.root.position.z = 0.075 * (Math.abs(px) + Math.abs(py)); stage.render(blend ?? cur.size); dirty = false; } requestAnimationFrame(loop); };
  addEventListener('resize', resize); resize(); show(make(NOTES.find((n) => n.id === q.get('note')) ?? NOTES[0])); if (q.has('open')) { cur.pose(1); cur.group.rotation.z = cur.tilt * 0.12; flip(); }
  if (matchMedia('(hover: hover)').matches && !reduce) $('#hero').addEventListener('pointermove', (e) => { tx = (e.clientX / innerWidth - 0.5) * 2; ty = (e.clientY / innerHeight - 0.5) * 2; });
  el.addEventListener('click', toggle); $('#open').addEventListener('click', toggle); $('#deal').addEventListener('click', () => deal()); requestAnimationFrame(loop);
  document.body.classList.add('ready');
  if (q.has('solo')) { setTimeout(() => (document.body.dataset.done = 1), 300); return; }

  // The full set, photographed folded and open.
  const wall = new Stage(document.createElement('canvas'), { preserve: true }), Z = 640; wall.min = 3.3; wall.size(Z, Z, 1); const grid = $('#grid');
  const tiles = NOTES.map((d) => { const b = document.createElement('button'); b.className = light(d.stage) ? '' : 'dark'; b.style.background = d.stage; b.setAttribute('aria-label', `Look at ${d.name}`); b.innerHTML = '<canvas></canvas><canvas></canvas><span></span>'; b.querySelector('span').textContent = d.name; grid.append(b); return b; });
  for (const [i, d] of NOTES.entries()) {
    await new Promise((f) => setTimeout(f, 30)); const s = 400 + i * 7, n = new Note(d, s, textFor(s + i), wall.env, 8); wall.root.add(n.group); wall.color.set(d.stage); const cs = tiles[i].querySelectorAll('canvas');
    [0, 1].forEach((o) => { n.pose(o); n.group.rotation.z = n.tilt * (o ? 0.12 : 1); wall.insets = o ? { top: 0.07, bottom: 0.14, side: 0.08 } : { top: 0.16, bottom: 0.16, side: 0.16 }; wall.render(n.size); cs[o].width = cs[o].height = Z; cs[o].getContext('2d').drawImage(wall.r.domElement, 0, 0); });
    wall.root.remove(n.group); n.dispose(); tiles[i].classList.add('in'); tiles[i].addEventListener('click', () => { scrollTo({ top: 0, behavior: reduce ? 'auto' : 'smooth' }); deal(d); });
  }
  wall.r.dispose(); document.body.dataset.done = 1; next ??= make(pick());
}
start().catch((e) => { $('#line').textContent = 'This page needs 3D graphics (WebGL), and the browser did not provide it.'; document.body.classList.add('ready'); console.error(e); });
