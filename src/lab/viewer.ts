// AI lab viewer (lab.html): runs a scenario live in the browser or plays back a replay saved by
// `npm run lab -- ... --replay`, drawn top-down with the AI's intentions on top.
//
// URL parameters: ?scenario=siege&seed=3&opt=army=40&a=siegeEdge=1.3&b=...  (runs live)
//                 ?replay=/lab-out/siege-A-s3.json                            (plays a saved run)

import { AIParams, AIShape, AITrace, DEFAULT_AI, ROLE_EXPAND, ROLE_RAID, ROLE_WAVE } from '../core/ai';
import { BUILDING_STATS, HALF, UNIT_NAMES } from '../core/config';
import { VILLAGE_SITES } from '../core/terrain';
import { BAT_FIELDS, BLD_FIELDS, Frame, Result, Run, Sample } from './run';
import { SCENARIOS } from './scenarios';

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const cv = $<HTMLCanvasElement>('cv'), ctx = cv.getContext('2d')!;
const chart = $<HTMLCanvasElement>('chart'), cctx = chart.getContext('2d')!;
const TEAM = ['#5b8fe0', '#e0675b'], TEAM_LIGHT = ['#a9c8ff', '#ffb3a8'];
const LETTER = ['P', 'S', 'A', 'C', 'K'];

// ---------------------------------------------------------------------------------------------
// State
// ---------------------------------------------------------------------------------------------

let run: Run | null = null; // live run (null when playing a replay)
let frames: Frame[] = [];
let trace: AITrace[] = [];
let samples: Sample[] = [];
let frameEvery = 0.5;
let outcome = '';
let title = '';
let pos = 0; // fractional frame index when not following
let follow = true; // live: show the sim as it is now
let playing = true;
let sel = -1; // selected battalion id
const cam = { x: 0, z: 0, zoom: 1, fitted: false };

function parseKV(s: string): Record<string, number> {
  const out: Record<string, number> = {};
  for (const part of s.split(',')) {
    if (!part.trim()) continue;
    const [k, v] = part.split('=');
    out[k.trim()] = v === undefined || v === 'true' ? 1 : v === 'false' ? 0 : Number(v);
  }
  return out;
}

// ---------------------------------------------------------------------------------------------
// Sources
// ---------------------------------------------------------------------------------------------

function startLive() {
  const name = $<HTMLSelectElement>('scenario').value;
  const sc = SCENARIOS[name];
  const seed = Number($<HTMLInputElement>('seed').value) || 1;
  const opts = parseKV($<HTMLInputElement>('opts').value);
  const ai: Partial<AIParams>[] = [{}, {}];
  ai[sc.focus] = parseKV($<HTMLInputElement>('params').value) as Partial<AIParams>;
  ai[1 - sc.focus] = parseKV($<HTMLInputElement>('params2').value) as Partial<AIParams>;
  frameEvery = name === 'match' ? 2 : 0.5;
  try {
    run = new Run({ scenario: name, seed, opts, ai, frameEvery });
  } catch (e) { alert(String(e)); return; }
  frames = run.frames; trace = run.trace; samples = run.samples;
  outcome = ''; title = `${name} · seed ${seed} · live`;
  follow = true; playing = true; pos = 0; sel = -1;
  const q = new URLSearchParams({ scenario: name, seed: String(seed) });
  if ($<HTMLInputElement>('opts').value) q.set('opt', $<HTMLInputElement>('opts').value);
  if ($<HTMLInputElement>('params').value) q.set('a', $<HTMLInputElement>('params').value);
  if ($<HTMLInputElement>('params2').value) q.set('b', $<HTMLInputElement>('params2').value);
  history.replaceState(null, '', '?' + q);
  renderTrace();
}

function loadReplay(res: Result, name: string) {
  if (!res.frames?.length) { alert('this file has no frames (save it with --replay)'); return; }
  run = null;
  frames = res.frames; trace = res.trace; samples = res.samples;
  frameEvery = frames.length > 1 ? frames[1].t - frames[0].t : 0.5;
  outcome = `${res.outcome} at ${res.time}s · score ${res.score}`;
  title = `${res.spec.scenario} · seed ${res.spec.seed} · ${res.spec.label ?? ''} · replay ${name}`;
  follow = false; pos = 0; playing = true; sel = -1;
  renderTrace();
}

// ---------------------------------------------------------------------------------------------
// Drawing
// ---------------------------------------------------------------------------------------------

function currentFrame(): Frame | null {
  if (run && follow) return run.snapshot();
  if (!frames.length) return null;
  return frames[Math.max(0, Math.min(frames.length - 1, Math.round(pos)))];
}

const sx = (x: number) => cv.width / 2 + (x - cam.x) * cam.zoom;
const sy = (z: number) => cv.height / 2 + (z - cam.z) * cam.zoom;

function fit() {
  const r = cv.getBoundingClientRect();
  const dpr = devicePixelRatio || 1;
  cv.width = r.width * dpr; cv.height = r.height * dpr;
  if (!cam.fitted) { cam.zoom = Math.min(cv.width, cv.height) / (HALF * 2 + 40); cam.fitted = true; }
  const cr = chart.getBoundingClientRect();
  chart.width = cr.width * dpr; chart.height = cr.height * dpr;
}

function drawShape(s: AIShape) {
  ctx.strokeStyle = s.c; ctx.fillStyle = s.c;
  ctx.setLineDash('dash' in s && s.dash ? [6, 5] : []);
  if (s.k === 'line') {
    ctx.beginPath(); ctx.moveTo(sx(s.x0), sy(s.z0)); ctx.lineTo(sx(s.x1), sy(s.z1)); ctx.stroke();
  } else if (s.k === 'circle') {
    ctx.beginPath(); ctx.arc(sx(s.x), sy(s.z), Math.max(2, s.r * cam.zoom), 0, Math.PI * 2); ctx.stroke();
  } else {
    ctx.setLineDash([]);
    ctx.font = '12px system-ui'; ctx.textAlign = 'center';
    ctx.fillText(s.s, sx(s.x), sy(s.z));
  }
  ctx.setLineDash([]);
}

function draw() {
  const f = currentFrame();
  ctx.fillStyle = '#1b231d';
  ctx.fillRect(0, 0, cv.width, cv.height);
  // map and 100 m grid
  ctx.fillStyle = '#24302a';
  ctx.fillRect(sx(-HALF), sy(-HALF), HALF * 2 * cam.zoom, HALF * 2 * cam.zoom);
  ctx.strokeStyle = '#2c3a31'; ctx.lineWidth = 1;
  for (let v = -400; v <= 400; v += 100) {
    ctx.beginPath(); ctx.moveTo(sx(v), sy(-HALF)); ctx.lineTo(sx(v), sy(HALF)); ctx.stroke();
    ctx.beginPath(); ctx.moveTo(sx(-HALF), sy(v)); ctx.lineTo(sx(HALF), sy(v)); ctx.stroke();
  }
  if (!f) return;
  // villages
  VILLAGE_SITES.forEach((v, i) => {
    const o = f.v[i];
    ctx.fillStyle = o < 0 ? '#9a9a7a' : TEAM[o];
    const x = sx(v.x), y = sy(v.z), r = Math.max(3, 5 * cam.zoom);
    ctx.beginPath(); ctx.moveTo(x, y - r); ctx.lineTo(x + r, y); ctx.lineTo(x, y + r); ctx.lineTo(x - r, y); ctx.fill();
  });
  // buildings
  for (let i = 0; i < f.g.length; i += BLD_FIELDS) {
    const team = f.g[i + 1], type = f.g[i + 2], x = f.g[i + 3], z = f.g[i + 4], hp = f.g[i + 5], prog = f.g[i + 6];
    const r = Math.max(2, BUILDING_STATS[type].radius * cam.zoom);
    ctx.fillStyle = prog < 1 ? '#3a4a40' : team ? '#7a3c35' : '#35507a';
    ctx.strokeStyle = TEAM[team];
    ctx.setLineDash(prog < 1 ? [3, 3] : []);
    ctx.beginPath(); ctx.arc(sx(x), sy(z), r, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
    ctx.setLineDash([]);
    if (hp < 0.999) {
      ctx.strokeStyle = hp > 0.5 ? '#8fd18f' : hp > 0.25 ? '#e0c25b' : '#e05b5b'; ctx.lineWidth = 2;
      ctx.beginPath(); ctx.arc(sx(x), sy(z), r + 2, -Math.PI / 2, -Math.PI / 2 + hp * Math.PI * 2); ctx.stroke();
      ctx.lineWidth = 1;
    }
    if (type === 7 && cam.zoom > 0.6) { // tower range
      ctx.strokeStyle = TEAM[team] + '40';
      ctx.beginPath(); ctx.arc(sx(x), sy(z), 40 * cam.zoom, 0, Math.PI * 2); ctx.stroke();
    }
  }
  // order lines
  const showOrders = $<HTMLInputElement>('orders').checked;
  // battalions
  let selInfo: number[] | null = null;
  for (let i = 0; i < f.b.length; i += BAT_FIELDS) {
    const id = f.b[i], team = f.b[i + 1], type = f.b[i + 2], ax = f.b[i + 4], az = f.b[i + 5], dx = f.b[i + 6], dz = f.b[i + 7];
    const fr = f.b[i + 8], dp = f.b[i + 9], st = f.b[i + 10], tag = f.b[i + 11], ox = f.b[i + 12], oz = f.b[i + 13];
    const mode = st & 3, engaged = (st & 28) !== 0;
    if (id === sel) selInfo = f.b.slice(i, i + BAT_FIELDS);
    if ((showOrders || id === sel) && mode !== 0) {
      ctx.strokeStyle = id === sel ? '#ffffff' : TEAM_LIGHT[team] + '55';
      ctx.beginPath(); ctx.moveTo(sx(ax), sy(az)); ctx.lineTo(sx(ox), sy(oz)); ctx.stroke();
    }
    // rectangle: anchor is the front centre, facing (dx,dz)
    const cx = ax - dx * dp / 2, cz = az - dz * dp / 2;
    ctx.save();
    ctx.translate(sx(cx), sy(cz));
    ctx.rotate(Math.atan2(dz, dx));
    const w = Math.max(2, dp * cam.zoom), h = Math.max(3, fr * cam.zoom);
    ctx.globalAlpha = mode === 0 && !engaged ? 0.55 : 1;
    ctx.fillStyle = tag === ROLE_WAVE ? TEAM[team] : TEAM_LIGHT[team];
    ctx.fillRect(-w / 2, -h / 2, w, h);
    ctx.globalAlpha = 1;
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(w / 2 - Math.max(1, w * 0.15), -h / 2, Math.max(1, w * 0.15), h); // front edge
    if (engaged) { ctx.strokeStyle = (st & 16) ? '#ffef5c' : '#ff9a3c'; ctx.lineWidth = 2; ctx.strokeRect(-w / 2 - 1, -h / 2 - 1, w + 2, h + 2); ctx.lineWidth = 1; }
    if (tag === ROLE_RAID || tag === ROLE_EXPAND) { ctx.strokeStyle = tag === ROLE_RAID ? '#ffb347' : '#9be27a'; ctx.strokeRect(-w / 2 - 2, -h / 2 - 2, w + 4, h + 4); }
    if (id === sel) { ctx.strokeStyle = '#ffffff'; ctx.lineWidth = 2; ctx.strokeRect(-w / 2 - 3, -h / 2 - 3, w + 6, h + 6); ctx.lineWidth = 1; }
    ctx.restore();
    if (cam.zoom > 1.6) {
      ctx.fillStyle = '#0d120f'; ctx.font = `${Math.min(14, 4 * cam.zoom)}px system-ui`; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      ctx.fillText(LETTER[type], sx(cx), sy(cz));
      ctx.textBaseline = 'alphabetic';
    }
  }
  // AI intentions
  const showS = [$<HTMLInputElement>('shapes0').checked, $<HTMLInputElement>('shapes1').checked];
  ctx.lineWidth = 1.5;
  for (const s of f.s) {
    const team = s.c === '#ff8a7a' ? 1 : s.c === '#7fb4ff' ? 0 : -1;
    if (team >= 0 ? showS[team] : showS[0] || showS[1]) drawShape(s);
  }
  ctx.lineWidth = 1;
  // HUD
  const n = [0, 0];
  for (let i = 0; i < f.b.length; i += BAT_FIELDS) n[f.b[i + 1]] += f.b[i + 3];
  $('hud').innerHTML = `${title}<br>t = ${f.t.toFixed(1)} s · <span style="color:${TEAM[0]}">${n[0]}</span> vs <span style="color:${TEAM[1]}">${n[1]}</span> soldiers`
    + (run?.done || outcome ? `<br><b>${run?.done ? run.result().outcome + ' · score ' + run.result().score : outcome}</b>` : '');
  $('clock').textContent = `${f.t.toFixed(1)}s`;
  showInfo(selInfo, f);
}

function showInfo(b: number[] | null, f: Frame) {
  const el = $('info');
  if (!b) { el.textContent = sel >= 0 ? `battalion ${sel} is gone` : 'click a battalion'; return; }
  const st = b[10];
  const mode = ['idle', 'move', 'attack'][st & 3];
  const what = [st & 4 ? 'shooting/charging a battalion' : '', st & 8 ? 'attacking a building' : '', st & 16 ? 'in melee' : ''].filter(Boolean).join(', ');
  const tag = b[11] === ROLE_WAVE ? 'wave' : b[11] === ROLE_RAID ? 'raid' : b[11] === ROLE_EXPAND ? 'expansion escort' : b[11] === -1 ? 'home' : 'scripted';
  el.textContent = `#${b[0]} team ${b[1]} ${UNIT_NAMES[b[2]]} × ${b[3]}\nrole ${tag} · ${mode}${what ? ' · ' + what : ''}\nat (${b[4]}, ${b[5]}) → order (${b[12]}, ${b[13]})  [${Math.round(Math.hypot(b[12] - b[4], b[13] - b[5]))} m]\nframe t=${f.t}`;
}

function drawChart() {
  const W = chart.width, H = chart.height;
  cctx.fillStyle = '#0e1310'; cctx.fillRect(0, 0, W, H);
  if (samples.length < 2) return;
  const T = Math.max(samples[samples.length - 1].t, 1);
  const max = Math.max(1, ...samples.map((s) => Math.max(s.str[0], s.str[1])));
  const line = (get: (s: Sample) => number, col: string, scale: number, dash = false) => {
    cctx.strokeStyle = col; cctx.setLineDash(dash ? [4, 3] : []);
    cctx.beginPath();
    samples.forEach((s, i) => { const x = (s.t / T) * W, y = H - 4 - (get(s) / scale) * (H - 8); if (i) cctx.lineTo(x, y); else cctx.moveTo(x, y); });
    cctx.stroke(); cctx.setLineDash([]);
  };
  line((s) => s.cover, '#8a8a8a', 360, true);
  line((s) => s.str[0], TEAM[0], max);
  line((s) => s.str[1], TEAM[1], max);
  const f = currentFrame();
  if (f) { cctx.strokeStyle = '#fff'; cctx.beginPath(); cctx.moveTo((f.t / T) * W, 0); cctx.lineTo((f.t / T) * W, H); cctx.stroke(); }
  cctx.fillStyle = '#7c897f'; cctx.font = `${10 * (devicePixelRatio || 1)}px system-ui`;
  cctx.fillText('army strength · surround° (dashed)', 4, 11 * (devicePixelRatio || 1));
}

let traceShown = 0;
function renderTrace() {
  const el = $('trace');
  el.innerHTML = '';
  traceShown = 0;
  appendTrace();
}
function appendTrace() {
  const el = $('trace');
  for (; traceShown < trace.length; traceShown++) {
    const e = trace[traceShown];
    const d = document.createElement('div');
    d.className = 't' + e.team;
    d.dataset.t = String(e.t);
    d.textContent = `${e.t.toFixed(1).padStart(6)} ${e.kind.padEnd(8)} ${e.msg}`;
    d.onclick = () => seek(e.t);
    el.appendChild(d);
  }
}
function markTrace(t: number) {
  for (const d of $('trace').children as HTMLCollectionOf<HTMLElement>) d.classList.toggle('future', Number(d.dataset.t) > t + 0.01);
}

function seek(t: number) {
  if (!frames.length) return;
  let i = frames.findIndex((f) => f.t >= t - 0.01);
  if (i < 0) i = frames.length - 1;
  pos = i; follow = false; playing = false;
  updatePlay();
}

// ---------------------------------------------------------------------------------------------
// Loop and controls
// ---------------------------------------------------------------------------------------------

function updatePlay() { $('play').textContent = playing ? '❚❚' : '▶'; }

let last = performance.now(), acc = 0;
function loop(now: number) {
  const dt = Math.min(0.1, (now - last) / 1000);
  last = now;
  const sp = $<HTMLSelectElement>('speed').value;
  if (playing) {
    if (run && follow && !run.done) {
      if (sp === 'max') {
        const t = performance.now();
        while (performance.now() - t < 30 && !run.done) run.step(5);
      } else {
        acc += dt * 20 * Number(sp);
        const n = Math.floor(acc);
        acc -= n;
        if (n) run.step(n);
      }
      appendTrace();
    } else if (!follow) {
      pos += (dt * (sp === 'max' ? 64 : Number(sp))) / frameEvery;
      if (pos >= frames.length - 1) {
        pos = frames.length - 1;
        if (run) follow = true; else playing = false;
        updatePlay();
      }
    }
  }
  const tl = $<HTMLInputElement>('timeline');
  tl.max = String(Math.max(0, frames.length - 1));
  if (document.activeElement !== tl) tl.value = String(follow ? frames.length - 1 : Math.round(pos));
  draw();
  drawChart();
  const f = currentFrame();
  if (f) markTrace(f.t);
  requestAnimationFrame(loop);
}

function setup() {
  const scSel = $<HTMLSelectElement>('scenario');
  for (const sc of Object.values(SCENARIOS)) scSel.add(new Option(sc.name, sc.name));
  const showAbout = () => {
    const sc = SCENARIOS[scSel.value];
    $('about').textContent = `${sc.about} Options: ${Object.entries(sc.opts).map(([k, v]) => `${k}=${v}`).join(' ')}`;
  };
  scSel.onchange = showAbout;
  $('paramList').textContent = Object.entries(DEFAULT_AI).map(([k, v]) => `${k.padEnd(16)} ${v}`).join('\n');
  $('run').onclick = startLive;
  $('play').onclick = () => {
    playing = !playing;
    if (playing && !run && pos >= frames.length - 1) pos = 0;
    updatePlay();
  };
  $('stepf').onclick = () => {
    playing = false; updatePlay();
    if (run && follow) run.step(10);
    else { pos = Math.min(frames.length - 1, Math.round(pos) + 1); if (run && pos >= frames.length - 1) follow = true; }
  };
  $('stepb').onclick = () => { playing = false; updatePlay(); if (follow) pos = frames.length - 1; follow = false; pos = Math.max(0, Math.round(pos) - 1); };
  $<HTMLInputElement>('timeline').oninput = (e) => {
    const v = Number((e.target as HTMLInputElement).value);
    if (run && v >= frames.length - 1) follow = true;
    else { follow = false; pos = v; }
  };
  $<HTMLInputElement>('file').onchange = async (e) => {
    const file = (e.target as HTMLInputElement).files?.[0];
    if (file) loadReplay(JSON.parse(await file.text()), file.name);
  };
  // pan (drag), zoom (wheel), select (click)
  let drag: { x: number; y: number; cx: number; cz: number; moved: boolean } | null = null;
  cv.onmousedown = (e) => { drag = { x: e.clientX, y: e.clientY, cx: cam.x, cz: cam.z, moved: false }; };
  window.onmousemove = (e) => {
    if (!drag) return;
    const dpr = devicePixelRatio || 1;
    if (Math.abs(e.clientX - drag.x) + Math.abs(e.clientY - drag.y) > 3) drag.moved = true;
    cam.x = drag.cx - ((e.clientX - drag.x) * dpr) / cam.zoom;
    cam.z = drag.cz - ((e.clientY - drag.y) * dpr) / cam.zoom;
  };
  window.onmouseup = (e) => {
    if (drag && !drag.moved) pick(e);
    drag = null;
  };
  cv.onwheel = (e) => {
    e.preventDefault();
    const dpr = devicePixelRatio || 1, r = cv.getBoundingClientRect();
    const px = (e.clientX - r.left) * dpr, py = (e.clientY - r.top) * dpr;
    const wx = cam.x + (px - cv.width / 2) / cam.zoom, wz = cam.z + (py - cv.height / 2) / cam.zoom;
    cam.zoom = Math.max(0.3, Math.min(20, cam.zoom * Math.exp(-e.deltaY * 0.0015)));
    cam.x = wx - (px - cv.width / 2) / cam.zoom; cam.z = wz - (py - cv.height / 2) / cam.zoom;
  };
  window.onkeydown = (e) => {
    if ((e.target as HTMLElement).tagName === 'INPUT') return;
    if (e.key === ' ') { e.preventDefault(); $('play').click(); }
    if (e.key === 'ArrowRight') $('stepf').click();
    if (e.key === 'ArrowLeft') $('stepb').click();
  };
  window.onresize = fit;
  fit();

  const q = new URLSearchParams(location.search);
  if (q.get('replay')) {
    const url = q.get('replay')!;
    fetch(url).then((r) => r.json()).then((res) => loadReplay(res, url.split('/').pop()!)).catch((e) => alert(`couldn't load ${url}: ${e}`));
  } else {
    if (q.get('scenario')) scSel.value = q.get('scenario')!;
    if (q.get('seed')) $<HTMLInputElement>('seed').value = q.get('seed')!;
    $<HTMLInputElement>('opts').value = q.get('opt') ?? '';
    $<HTMLInputElement>('params').value = q.get('a') ?? '';
    $<HTMLInputElement>('params2').value = q.get('b') ?? '';
    startLive();
  }
  showAbout();
  requestAnimationFrame(loop);
}

function pick(e: MouseEvent) {
  const f = currentFrame();
  if (!f || e.target !== cv) return;
  const dpr = devicePixelRatio || 1, r = cv.getBoundingClientRect();
  const wx = cam.x + ((e.clientX - r.left) * dpr - cv.width / 2) / cam.zoom;
  const wz = cam.z + ((e.clientY - r.top) * dpr - cv.height / 2) / cam.zoom;
  let best = -1, bd = Math.max(8, 14 / cam.zoom);
  for (let i = 0; i < f.b.length; i += BAT_FIELDS) {
    const dx = f.b[i + 6], dz = f.b[i + 7], dp = f.b[i + 9];
    const cx = f.b[i + 4] - dx * dp / 2, cz = f.b[i + 5] - dz * dp / 2;
    const d = Math.hypot(cx - wx, cz - wz);
    if (d < bd) { bd = d; best = f.b[i]; }
  }
  sel = best;
}

setup();
