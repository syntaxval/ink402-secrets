import { NOTES } from './designs.js';
import { Note, Stage } from './stage.js';
import { blot, tint } from './art.js';
import { lerp, clamp } from './util.js';
import * as THREE from 'three';

// Invented examples. In the real app the text only exists in the browsers of people who know it.
const DATA = [
  ['fern', 'Why I really water my neighbour’s plants', 0.4, 6, 'There is a bench by the river with a loose board. I leave a note there every spring. My neighbour writes back. We have never mentioned it on the stairs.'],
  ['school', 'What I did on my last day of school', 0.1, 23, 'I put the class hamster in my bag and took him home. He lived four more years. His name was changed to Gerald.'],
  ['gold', 'The family recipe is a lie', 1.5, 3, 'It is from the back of a packet. My grandmother made me promise. I am the last one who knows.'],
  ['airmail', 'The postcard I never sent', 0.25, 11, 'I bought it in Lisbon, wrote the address and one line: come here. It has been in my coat for six years. I bought a new coat and moved it over.'],
  ['song', 'I still practise at night', 0.2, 8, 'I told everyone I quit the piano because I got busy.'],
  ['graph', 'How I pass every job interview', 0.75, 41, 'I ask them what they would fix first. Then I stop talking. They hire the person who listened to them for forty minutes.'],
  ['marble', 'Who sends the flowers', 0.5, 5, 'Every year I buy myself flowers, sign a different name, and act surprised at my desk. This year someone asked who he was, and I heard myself describe a whole person. I have started to miss him.'],
  ['bank', 'What I found in a library book', 0.3, 17, 'A fifty, folded very small, at page 212. I put it back with another one. I check every winter. There are now five.'],
  ['cotton', 'I kept the letter', 0.15, 2, 'I told her I burned it. It is in the piano stool, under the music nobody plays.'],
  ['washi', 'The best view in my city', 0.6, 29, 'The car park behind the old station, top floor, ten minutes after it rains. Bring something warm. Tell nobody. Well.'],
  ['night', 'Where I go on Thursdays', 0.35, 14, 'Not to the gym. I sit in the planetarium. They know me there. I have my own seat and I have never told anyone it helps.'],
  ['map', 'A place that is not on the map', 0.8, 9, 'Follow the wall past the second gate until it stops. There is a spring, and a cup on a string. I replace the string every May.'],
].map(([d, title, price, know, text], i) => ({ id: String(i + 1), design: NOTES.find((n) => n.id === d), seed: 940 + i * 13, title, price, know, text }));
const items = [...DATA], mine = [];
const FEE = 0.02;
let balance = 5;
Object.assign(DATA[1], { mine: 'bought', number: 9, from: 4 }); mine.push(DATA[1]);

const $ = (s) => document.querySelector(s), reduce = matchMedia('(prefers-reduced-motion: reduce)').matches, q = new URLSearchParams(location.search);
const usd = (n) => `$${n.toFixed(2)}`, nth = (n) => n + ({ one: 'st', two: 'nd', few: 'rd' }[new Intl.PluralRules('en', { type: 'ordinal' }).select(n)] ?? 'th');
const people = (n) => (n === 0 ? 'Only you know' : n === 1 ? '1 person knows' : `${n} people know`);
const ease = (t) => (t < 0.5 ? 4 * t ** 3 : 1 - (-2 * t + 2) ** 3 / 2), out = (t) => 1 - (1 - t) ** 4;
const light = (c) => { const [r, g, b] = [1, 3, 5].map((i) => parseInt(c.slice(i, i + 2), 16)); return r * 0.3 + g * 0.59 + b * 0.11 > 140; };
const wait = (ms) => new Promise((f) => setTimeout(f, ms)), el = (tag, props = {}, ...kids) => { const e = Object.assign(document.createElement(tag), props); e.append(...kids); return e; };

async function start() {
  await Promise.all(['La Belle Aurore', 'Homemade Apple', 'Nothing You Could Do', 'Cedarville Cursive', 'Courier Prime'].map((f) => document.fonts.load(`40px "${f}"`)).concat(document.fonts.load('italic 40px "EB Garamond"')));
  const stage = new Stage($('#stage')), aniso = stage.r.capabilities.getMaxAnisotropy(), anims = new Set();
  let cur, dirty = true, px = 0, py = 0, tx = 0, ty = 0, visit = 0, blend = null;

  // ---- the stage: one note, full screen
  const fit = () => { const w = innerWidth, h = innerHeight, m = w < 700; stage.min = m ? 2.1 : 4; stage.insets = { top: m ? 0.11 : 0.1, bottom: clamp(($('#bar').offsetHeight + 18) / h, 0.12, 0.5), side: m ? 0.07 : 0.1 }; stage.size(w, h, Math.min(devicePixelRatio, 2)); dirty = true; };
  const animate = (ms, fn) => new Promise((done) => { if (reduce) { fn(1); dirty = true; return done(); } const t0 = performance.now(), a = (now) => { const t = clamp((now - t0) / ms); fn(t); dirty = true; if (t === 1) { anims.delete(a); done(); } }; anims.add(a); });
  const loop = (now) => { for (const a of [...anims]) a(now); px += (tx - px) * 0.07; py += (ty - py) * 0.07; if (Math.abs(tx - px) + Math.abs(ty - py) > 0.0015) dirty = true; if (dirty && cur && document.body.dataset.view === 'stage') { stage.root.rotation.set(py * 0.09, px * 0.11, 0); stage.root.position.z = 0.075 * (Math.abs(px) + Math.abs(py)); stage.render(blend ?? cur.size); dirty = false; } requestAnimationFrame(loop); };
  const paper = (d, seed, text) => { const n = new Note(d, seed, text, stage.env, aniso); n.near = innerWidth < 700; n.pose(0); return n; };
  const theme = (c) => { document.body.classList.toggle('dark', !!c && !light(c)); document.documentElement.style.background = c ?? '#fff'; $('meta[name=theme-color]').content = c ?? '#ffffff'; };
  const put = (n) => { if (cur) { stage.root.remove(cur.group); cur.dispose(); } cur = n; stage.root.add(n.group); n.group.rotation.z = n.tilt * (n.open ? 0.12 : 1); stage.color.set(n.design.stage); theme(n.design.stage); dirty = true; };
  const turn = async (to) => { const n = cur, a = n.open; if (a === to) return; await animate(1250, (t) => { const e = lerp(a, to, ease(t)); n.pose(e); n.group.rotation.z = lerp(n.tilt, n.tilt * 0.12, e); }); };
  const bar = (title, sub, ...buttons) => { $('#title').textContent = title; $('#sub').replaceChildren(...[sub].flat()); $('#go').replaceChildren(...buttons.map(([label, fn, main]) => el('button', { textContent: label, className: main ? 'main' : '', onclick: fn }))); fit(); };
  const note = (text) => { const s = el('small', { textContent: text }); s.style.gridColumn = `1 / span ${$('#go').children.length}`; $('#go').append(s); fit(); };
  const crest = (seed, color) => tint(blot(seed, 220), color);

  // ---- reading and buying one note
  const showNote = async (s) => {
    const v = ++visit; view('stage'); $('#knowers').replaceChildren(); const known = !!s.mine; put(paper(s.design, s.seed, known ? s.text : '')); $('#read').textContent = '';
    if (known) { reading(s); await wait(350); if (v !== visit) return; await turn(1); if (v === visit) reading(s); return; }
    const pick = el('select', { ariaLabel: 'How long to wait' }, ...['3 minutes', '1 hour', '1 day'].map((t, i) => el('option', { textContent: t, selected: i === 1 })));
    const ruler = document.createElement('canvas').getContext('2d'), snug = () => { ruler.font = getComputedStyle(pick).font; pick.style.width = `${Math.ceil(ruler.measureText(pick.value).width) + 2}px`; }; pick.addEventListener('change', snug);
    bar(s.title, [`${people(s.know)}. If nobody answers within `, pick, ' you get the price back.'], [`Pay ${usd(s.price)}`, () => buy(s, pick.value, v), true]); snug(); note(`plus ${usd(FEE)} network fee`);
  };
  const reading = (s) => {
    const o = cur.open > 0.5; $('#read').textContent = o ? s.text : '';
    const sub = s.mine === 'wrote' ? `You wrote this. ${s.know ? people(s.know) : 'Nobody else knows yet'}.` : `You are the ${nth(s.number)} to know. You heard it from ${s.from ? `the ${nth(s.from)}` : 'the author'}.`;
    bar(s.title, sub, [o ? 'Fold it' : 'Open it', async () => { const v = visit; await turn(o ? 0 : 1); if (v === visit) reading(s); }], ['Back to all notes', () => (location.hash = '#/'), true]);
  };
  const buy = async (s, time, v) => {
    if (balance < s.price + FEE) return bar(s.title, `You have ${usd(balance)}. This costs ${usd(s.price + FEE)}.`, ['Back to all notes', () => (location.hash = '#/'), true]);
    balance -= s.price + FEE; money(); const n = cur, W = 2.8 * Math.max(1, stage.cam.aspect), ink = light(s.design.stage) ? '#1d1d1f' : '#ffffff';
    bar('Waiting for someone who knows', `Your ${usd(s.price)} is waiting too. If nobody answers within ${time}, you get it back.`);
    // The people who know, each as their own ink mark.
    const show = Math.min(s.know, innerWidth < 700 ? 6 : 8), row = $('#knowers'); row.style.setProperty('--n', innerWidth < 700 ? Math.min(3, show) : show);
    const marks = Array.from({ length: show }, (_, i) => { const m = el('figure', {}, crest(s.seed * 3 + i, ink), el('figcaption', { textContent: i ? nth(i + 1) : 'Author' })); m.style.animationDelay = `${0.35 + i * 0.09}s`; return m; }); row.replaceChildren(...marks); row.className = 'on';
    const more = $('#more'); more.textContent = s.know > show ? `and ${s.know - show} more` : '';
    await animate(850, (t) => { n.group.position.x = W * ease(t); n.group.rotation.z = n.tilt - 0.4 * ease(t); }); if (v !== visit) return;
    const ready = paper(s.design, s.seed, s.text); await wait(3200); if (v !== visit) return ready.dispose();
    const who = Math.min(show - 1, 2), r = marks[who].getBoundingClientRect(); s.mine = 'bought'; s.number = s.know + 1; s.from = who; s.know++; if (!mine.includes(s)) mine.unshift(s);
    if (who) s.from = who + 1; marks.forEach((m, i) => m.classList.add(i === who ? 'yes' : 'no')); more.textContent = '';
    bar(who ? `The ${nth(who + 1)} is passing it to you` : 'The author is passing it to you', ' '); await wait(1500); if (v !== visit) return ready.dispose();
    put(ready); const vh = 2 * stage.cam.position.length() * Math.tan((stage.cam.fov * Math.PI) / 360), X = ((r.left + r.width / 2) / innerWidth - 0.5) * vh * stage.cam.aspect, Y = -((r.top + r.height / 2) / innerHeight - 0.5) * vh; row.className = 'on gone';
    await animate(1150, (t) => { const e = ease(t); ready.group.scale.setScalar(lerp(0.02, 1, e)); ready.group.position.set(X * (1 - e), Y * (1 - e), 0.16 * Math.sin(Math.PI * t)); ready.group.rotation.z = ready.tilt + 0.7 * (1 - e); }); row.replaceChildren(); row.className = ''; if (v !== visit) return;
    await turn(1); if (v === visit) reading(s); shoot(s);
  };

  // ---- writing
  let draft = null, bag = [];
  const pick = () => { const rare = NOTES.filter((n) => n.rare); if (Math.random() < 0.05) return rare[(Math.random() * 3) | 0]; if (!bag.length) bag = NOTES.filter((n) => !n.rare).sort(() => Math.random() - 0.5); const d = bag.pop(); return d === cur?.design ? pick() : d; };
  $('#form').addEventListener('submit', (e) => {
    e.preventDefault(); const f = e.target, text = f.text.value.trim(), title = f.title.value.trim(), price = Number(f.price.value.replace(',', '.')), say = $('#problem');
    if (!text) { say.textContent = 'Write your secret first.'; return f.text.focus(); } if (!title) { say.textContent = 'Add the line people see before they pay.'; return f.title.focus(); } if (!(price >= 0.01 && price <= 1000)) { say.textContent = 'Set a price of at least $0.01.'; return f.price.focus(); }
    say.textContent = ''; draft = { id: String(Date.now()), title, text, price, know: 0, mine: 'wrote' }; location.hash = '#/fold';
  });
  $('#form').addEventListener('input', () => { $('#problem').textContent = ''; });
  $('#form').text.addEventListener('input', (e) => { const n = e.target.value.length, c = $('#count'); c.textContent = n > 450 ? `${700 - n} left` : ''; e.target.style.height = 'auto'; e.target.style.height = `${e.target.scrollHeight}px`; });
  const deal = async (first) => {
    const v = visit, d = pick(), seed = (Math.random() * 1e6) | 0, n = paper(d, seed, draft.text), old = cur; n.pose(1); Object.assign(draft, { design: d, seed }); const W = 2.8 * Math.max(1, stage.cam.aspect), a = n.tilt * 0.12;
    if (first || !old) put(n); else { stage.root.add(n.group); cur = n; }
    const from = stage.color.clone(), to = new THREE.Color(d.stage), s0 = old && !first ? old.size.slice() : n.size; theme(d.stage); offer(); $('#go').inert = true; n.group.position.x = W;
    await animate(1000, (t) => { const o = ease(clamp(t * 1.35)), i = out(clamp((t - 0.12) / 0.88)); if (!first && old) { old.group.position.x = -W * o; old.group.rotation.z = 0.35 * o; } n.group.position.x = W * (1 - i); n.group.rotation.z = a - 0.45 * (1 - i); stage.color.copy(from).lerp(to, ease(clamp(t * 1.2))); blend = [lerp(s0[0], n.size[0], ease(t)), lerp(s0[1], n.size[1], ease(t))]; });
    blend = null; if (!first && old) { stage.root.remove(old.group); old.dispose(); } $('#go').inert = false; if (v !== visit) return;
  };
  const offer = () => { const d = draft.design; bar(d.name, `${d.line}${d.rare ? ' Rare, about 1 in 20.' : ''}`, ['Deal me another', () => deal()], ['Fold and sell', sell, true]); note(`costs ${usd(FEE)}`); };
  const sell = async () => {
    const v = visit, s = draft; balance -= FEE; money(); bar('Folding', 'Only you can open it now.'); await turn(0); items.unshift(s); mine.unshift(s); draft = null; $('#form').reset(); $('#form').text.style.height = ''; addTile(s); shoot(s); if (v !== visit) return;
    const done = () => bar('It’s for sale', 'When someone pays, this device passes it on, even with the page closed.', ['See it with the others', () => (location.hash = '#/'), true]);
    bar('It’s for sale', 'You are the only one who knows, so this device has to pass it on to the first buyer. Allow notifications and you can close the page.', ['Allow notifications', done, true], ['Later', () => (location.hash = '#/')]);
  };

  // ---- the wall
  const shots = new Stage(document.createElement('canvas'), { preserve: true }), Z = 640, ZH = 800; shots.min = 3.4; shots.size(Z, ZH, 1); let line = Promise.resolve();
  const tileOf = (s, where) => { const own = where === 'mine', b = el('a', { href: `#/note/${s.id}`, className: light(s.design.stage) ? '' : 'dark' }, el('canvas', { width: Z, height: ZH }), el('canvas', { width: Z, height: ZH }), el('span', {}, el('b', { textContent: s.title }), el('i', { textContent: own ? (s.mine === 'wrote' ? 'You wrote this' : `You are the ${nth(s.number)} to know`) : s.mine ? (s.mine === 'wrote' ? 'Yours' : 'You know this') : `${usd(s.price)}   ${people(s.know)}` }))); b.style.background = s.design.stage; b.dataset.id = s.id; return b; };
  const paste = (s) => { for (const t of document.querySelectorAll(`.grid a[data-id="${s.id}"]`)) { const c = t.querySelectorAll('canvas'); s.shots?.forEach((k, i) => c[i].getContext('2d').drawImage(k, 0, 0)); if (s.shots) t.classList.add('in'); } };
  // Photographs a note folded, and again with its flap lifted for when someone points at it.
  const shoot = (s) => (line = line.then(async () => { if (s.shots) return paste(s); await wait(20); const n = new Note(s.design, s.seed, '', shots.env, 8); shots.root.add(n.group); shots.color.set(s.design.stage); shots.insets = { top: 0.06, bottom: 0.335, side: 0.13 }; const size = n.size.slice(); s.shots = [0, 0.17].map((o) => { n.pose(o); n.group.rotation.z = n.tilt * (o ? 0.6 : 1); shots.render(size); const c = el('canvas', { width: Z, height: ZH }); c.getContext('2d').drawImage(shots.r.domElement, 0, 0); return c; }); shots.root.remove(n.group); n.dispose(); paste(s); }));
  const addTile = (s) => { $('#all').prepend(tileOf(s)); };
  const fill = () => { $('#all').replaceChildren(...items.map((s) => tileOf(s))); $('#own').replaceChildren(...mine.map((s) => tileOf(s, 'mine'))); $('#none').hidden = mine.length > 0; items.forEach(paste); };
  const money = () => { $('#money').textContent = usd(balance); };

  // ---- moving between screens
  const view = (v) => { document.body.dataset.view = v; for (const a of document.querySelectorAll('nav a')) a.toggleAttribute('aria-current', a.hash === (location.hash || '#/')); if (v !== 'stage') { theme(null); $('#read').textContent = ''; } };
  let wallY = 0;
  const go = () => {
    const [, where, id] = (location.hash || '#/').split('/'); $('#knowers').className = ''; $('#knowers').replaceChildren(); $('#more').textContent = '';
    if (where === 'note') { const s = items.find((i) => i.id === id); if (s) { wallY = scrollY; scrollTo(0, 0); return showNote(s); } }
    visit++; if (where === 'fold' && draft) { view('stage'); scrollTo(0, 0); return deal(true); }
    if (where === 'write') { view('write'); scrollTo(0, 0); return $('#form').text.focus({ preventScroll: true }); }
    fill(); view(where === 'mine' ? 'mine' : 'wall'); scrollTo(0, where === 'mine' ? 0 : wallY);
  };
  $('#back').addEventListener('click', () => { location.hash = draft && location.hash === '#/fold' ? '#/write' : '#/'; });
  addEventListener('keydown', (e) => { if (e.key === 'Escape' && document.body.dataset.view === 'stage') $('#back').click(); });
  if (matchMedia('(hover: hover)').matches && !reduce) $('#hero').addEventListener('pointermove', (e) => { tx = (e.clientX / innerWidth - 0.5) * 2; ty = (e.clientY / innerHeight - 0.5) * 2; });
  addEventListener('resize', fit); addEventListener('hashchange', go); money(); requestAnimationFrame(loop); go(); document.body.classList.add('ready');
  for (const s of DATA) shoot(s); await line; document.body.dataset.done = 1;
}
start().catch((e) => { document.body.dataset.view = 'write'; document.body.innerHTML = '<p style="padding:40px">This page needs 3D graphics (WebGL), and the browser did not provide it.</p>'; console.error(e); });
