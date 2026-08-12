import * as THREE from 'three';

const FIRE_MS = 180;
const RANGE = 78;
const EYE = 1.52;
const INTERP_MS = 80;
const STATE_HZ = 40;
const PING_MS = 2000;

const view = document.getElementById('view');
const overlay = document.getElementById('overlay');
const nickEl = document.getElementById('nick');
const enterBtn = document.getElementById('enter');
const hpEl = document.getElementById('hp');
const timerEl = document.getElementById('timer');
const feedEl = document.getElementById('feed');
const bannerEl = document.getElementById('banner');
const boardEl = document.getElementById('scoreboard');
const dmgEl = document.getElementById('dmg');
const hitEl = document.getElementById('hitmark');
const pingEl = document.getElementById('ping');

const defaultNick = 'frag' + String((Math.random() * 100) | 0).padStart(2, '0');
nickEl.value = defaultNick;
nickEl.focus();
nickEl.select();

const keys = new Set();
const roster = new Map();
const remotes = new Map();
const snapBuf = [];
const tracers = [];
const feed = [];

let arena = null;
let boxes = [];
let pads = [];
let playerCfg = null;

let renderer, scene, camera, gun, clock;
let sun = null;
let padMats = [];

const me = {
  id: 0,
  name: defaultNick,
  x: 0,
  y: 0.1,
  z: 18,
  yaw: Math.PI,
  pitch: -0.18,
  vx: 0,
  vy: 0,
  vz: 0,
  hp: 100,
  alive: true,
  grounded: false,
  kills: 0,
  deaths: 0,
  wins: 0,
  color: '#c4a24a',
  spawnProtUntil: 0,
};

let ws = null;
let joined = false;
let joinSent = false;
let reconnectUsed = false;
let locked = false;
let clockOffset = 0;
let lastShot = 0;
let lastState = 0;
let lastPingAt = 0;
let pingMs = 0;
let round = { phase: 'warmup', endsAt: 0, scores: { round: 1, wins: [] }, leader: null };
let bannerTimer = 0;
let hitTimer = 0;
let dmgTimer = 0;
let bob = 0;
let gunKick = 0;
let showBoard = false;
let padLatch = new Set();

function serverNow() {
  return Date.now() + clockOffset;
}

function syncClock(t) {
  if (Number.isFinite(t)) clockOffset = t - Date.now();
}

function send(payload) {
  if (ws && ws.readyState === 1) ws.send(JSON.stringify(payload));
}

function clamp(v, lo, hi) {
  return Math.max(lo, Math.min(hi, v));
}

function lerp(a, b, t) {
  return a + (b - a) * t;
}

function lerpAng(a, b, t) {
  let d = b - a;
  while (d > Math.PI) d -= Math.PI * 2;
  while (d < -Math.PI) d += Math.PI * 2;
  return a + d * t;
}

function hexColor(hex, fallback = 0x888888) {
  if (typeof hex !== 'string') return fallback;
  const n = parseInt(hex.replace('#', ''), 16);
  return Number.isFinite(n) ? n : fallback;
}

function eyePos() {
  return [me.x, me.y + EYE, me.z];
}

function lookDir() {
  const cy = Math.cos(me.yaw);
  const sy = Math.sin(me.yaw);
  const cp = Math.cos(me.pitch);
  const sp = Math.sin(me.pitch);
  return [-sy * cp, sp, -cy * cp];
}

function makeLabel(text, color) {
  const c = document.createElement('canvas');
  c.width = 256;
  c.height = 64;
  const ctx = c.getContext('2d');
  ctx.clearRect(0, 0, 256, 64);
  ctx.fillStyle = 'rgba(12, 10, 8, 0.62)';
  ctx.fillRect(12, 14, 232, 36);
  ctx.strokeStyle = color || '#e6c12a';
  ctx.strokeRect(12, 14, 232, 36);
  ctx.font = '22px "Share Tech Mono", monospace';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillStyle = color || '#e6c12a';
  ctx.fillText(String(text).slice(0, 16), 128, 34);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  const mat = new THREE.SpriteMaterial({ map: tex, transparent: true, depthTest: true });
  const spr = new THREE.Sprite(mat);
  spr.scale.set(1.8, 0.45, 1);
  spr.userData.tex = tex;
  return spr;
}

function refreshLabel(sprite, text, color) {
  const tex = sprite.userData.tex;
  const ctx = tex.image.getContext('2d');
  ctx.clearRect(0, 0, 256, 64);
  ctx.fillStyle = 'rgba(12, 10, 8, 0.62)';
  ctx.fillRect(12, 14, 232, 36);
  ctx.strokeStyle = color || '#e6c12a';
  ctx.strokeRect(12, 14, 232, 36);
  ctx.font = '22px "Share Tech Mono", monospace';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillStyle = color || '#e6c12a';
  ctx.fillText(String(text).slice(0, 16), 128, 34);
  tex.needsUpdate = true;
}

function buildGun() {
  const g = new THREE.Group();
  const steel = new THREE.MeshLambertMaterial({ color: 0x2a2e28 });
  const rust = new THREE.MeshLambertMaterial({ color: 0x6b3a2a });
  const coil = new THREE.MeshLambertMaterial({
    color: 0xe6c12a,
    emissive: 0x8a6a10,
    emissiveIntensity: 0.9,
  });
  const stock = new THREE.Mesh(new THREE.BoxGeometry(0.08, 0.1, 0.28), rust);
  stock.position.set(0, -0.04, 0.08);
  const body = new THREE.Mesh(new THREE.BoxGeometry(0.09, 0.09, 0.42), steel);
  body.position.set(0, 0.01, -0.12);
  const barrel = new THREE.Mesh(new THREE.BoxGeometry(0.045, 0.045, 0.55), steel);
  barrel.position.set(0, 0.02, -0.48);
  const ring = new THREE.Mesh(new THREE.BoxGeometry(0.08, 0.08, 0.08), coil);
  ring.position.set(0, 0.02, -0.72);
  const sight = new THREE.Mesh(new THREE.BoxGeometry(0.012, 0.04, 0.04), coil);
  sight.position.set(0, 0.07, -0.22);
  g.add(stock, body, barrel, ring, sight);
  g.position.set(0.24, -0.22, -0.42);
  return g;
}

function addBoxMesh(b) {
  const sx = b.max[0] - b.min[0];
  const sy = b.max[1] - b.min[1];
  const sz = b.max[2] - b.min[2];
  const col = hexColor(b.color, 0x3a3f36);
  const emissive = b.color === '#c4a24a' ? 0x3a2e10 : 0x000000;
  const mat = new THREE.MeshLambertMaterial({
    color: col,
    emissive,
    emissiveIntensity: emissive ? 0.35 : 0,
  });
  const mesh = new THREE.Mesh(new THREE.BoxGeometry(sx, sy, sz), mat);
  mesh.position.set(
    (b.min[0] + b.max[0]) * 0.5,
    (b.min[1] + b.max[1]) * 0.5,
    (b.min[2] + b.max[2]) * 0.5,
  );
  scene.add(mesh);
}

function addPad(p) {
  const group = new THREE.Group();
  group.position.set(p.x, 0.08, p.z);
  const glow = new THREE.MeshLambertMaterial({
    color: 0x9aaa4a,
    emissive: 0x6a8020,
    emissiveIntensity: 1.1,
  });
  const rim = new THREE.MeshLambertMaterial({
    color: 0xe6c12a,
    emissive: 0xa88810,
    emissiveIntensity: 0.8,
  });
  const cyl = new THREE.Mesh(new THREE.CylinderGeometry(1.05, 1.05, 0.16, 10), glow);
  const disc = new THREE.Mesh(new THREE.CylinderGeometry(0.55, 0.55, 0.2, 8), rim);
  disc.position.y = 0.04;
  group.add(cyl, disc);
  const light = new THREE.PointLight(0xb8d24a, 1.4, 8, 2);
  light.position.y = 0.6;
  group.add(light);
  scene.add(group);
  padMats.push(glow, rim);
  pads.push({ x: p.x, z: p.z, impulse: p.impulse, r: 1.15, mesh: group });
}

function buildRemote(player) {
  const color = hexColor(player.color, 0x888888);
  const mat = new THREE.MeshLambertMaterial({ color });
  const dark = new THREE.MeshLambertMaterial({ color: 0x1a1612 });
  const root = new THREE.Group();
  const body = new THREE.Mesh(new THREE.CapsuleGeometry(0.42, 0.88, 2, 6), mat);
  body.position.y = 0.86;
  const visor = new THREE.Mesh(new THREE.BoxGeometry(0.42, 0.12, 0.18), dark);
  visor.position.set(0, 1.42, -0.28);
  const tag = makeLabel(player.name, player.color);
  tag.position.y = 2.05;
  root.add(body, visor, tag);
  root.position.set(player.x || 0, player.y || 0, player.z || 0);
  root.rotation.y = player.yaw || 0;

  root.userData = { mat, tag, visor };
  scene.add(root);
  remotes.set(player.id, root);
  return root;
}

function dropRemote(id) {
  const m = remotes.get(id);
  if (!m) return;
  scene.remove(m);
  m.traverse((o) => {
    if (o.geometry) o.geometry.dispose();
    if (o.material) {
      if (o.material.map) o.material.map.dispose();
      o.material.dispose();
    }
  });
  remotes.delete(id);
}

function upsertPlayer(p) {
  if (!p || p.id == null) return;
  const prev = roster.get(p.id) || {};
  const rec = {
    id: p.id,
    name: p.name ?? prev.name ?? 'frag',
    color: p.color ?? prev.color ?? '#888888',
    x: p.x ?? prev.x ?? 0,
    y: p.y ?? prev.y ?? 0,
    z: p.z ?? prev.z ?? 0,
    yaw: p.yaw ?? prev.yaw ?? 0,
    pitch: p.pitch ?? prev.pitch ?? 0,
    hp: p.hp ?? prev.hp ?? 100,
    kills: p.kills ?? prev.kills ?? 0,
    deaths: p.deaths ?? prev.deaths ?? 0,
    wins: p.wins ?? prev.wins ?? 0,
    alive: p.alive ?? prev.alive ?? true,
  };
  roster.set(p.id, rec);
  if (p.id === me.id) {
    me.hp = rec.hp;
    me.alive = rec.alive;
    me.kills = rec.kills;
    me.deaths = rec.deaths;
    me.wins = rec.wins;
    me.color = rec.color;
    updateHp();
  } else if (!remotes.has(p.id)) {
    buildRemote(rec);
  } else {
    const mesh = remotes.get(p.id);
    mesh.userData.mat.color.setHex(hexColor(rec.color));
    refreshLabel(mesh.userData.tag, rec.name, rec.color);
  }
}

function overlap(amin, amax, bmin, bmax) {
  return (
    amin[0] < bmax[0] &&
    amax[0] > bmin[0] &&
    amin[1] < bmax[1] &&
    amax[1] > bmin[1] &&
    amin[2] < bmax[2] &&
    amax[2] > bmin[2]
  );
}

function resolveAxis(x, y, z, axis, vel) {
  const r = playerCfg.radius;
  const h = playerCfg.height;
  let grounded = false;
  for (let n = 0; n < 4; n++) {
    const amin = [x - r, y, z - r];
    const amax = [x + r, y + h, z + r];
    let hit = false;
    for (const b of boxes) {
      if (!overlap(amin, amax, b.min, b.max)) continue;
      hit = true;
      if (axis === 0) {
        const left = amax[0] - b.min[0];
        const right = b.max[0] - amin[0];
        if (left < right) x -= left + 1e-4;
        else x += right + 1e-4;
        vel.x = 0;
      } else if (axis === 1) {
        const down = amax[1] - b.min[1];
        const up = b.max[1] - amin[1];
        if (down < up) {
          y -= down + 1e-4;
          if (vel.y > 0) vel.y = 0;
        } else {
          y += up + 1e-4;
          if (vel.y <= 0) {
            vel.y = 0;
            grounded = true;
          }
        }
      } else {
        const near = amax[2] - b.min[2];
        const far = b.max[2] - amin[2];
        if (near < far) z -= near + 1e-4;
        else z += far + 1e-4;
        vel.z = 0;
      }
      break;
    }
    if (!hit) break;
  }
  return { x, y, z, grounded };
}

function applyPads() {
  const r = playerCfg.radius;
  for (const pad of pads) {
    const dx = me.x - pad.x;
    const dz = me.z - pad.z;
    const on = dx * dx + dz * dz <= (pad.r + r) * (pad.r + r) && me.y < 1.35 && me.y > -0.1;
    const id = pad.x + ':' + pad.z;
    if (on && !padLatch.has(id)) {
      padLatch.add(id);
      me.vx += pad.impulse[0];
      me.vy = Math.max(me.vy, pad.impulse[1]);
      me.vz += pad.impulse[2];
      me.grounded = false;
    } else if (!on) {
      padLatch.delete(id);
    }
  }
}

function simulate(dt) {
  if (!playerCfg || !joined) return;
  if (!me.alive) {
    me.vx = 0;
    me.vz = 0;
    me.vy -= playerCfg.gravity * dt;
    me.y += me.vy * dt;
    if (me.y < 0) {
      me.y = 0;
      me.vy = 0;
    }
    return;
  }

  const walk = keys.has('shift');
  const speed = walk ? playerCfg.speed : playerCfg.sprint;
  let ix = 0;
  let iz = 0;
  if (keys.has('w')) iz -= 1;
  if (keys.has('s')) iz += 1;
  if (keys.has('a')) ix -= 1;
  if (keys.has('d')) ix += 1;
  const len = Math.hypot(ix, iz);
  if (len > 0) {
    ix /= len;
    iz /= len;
  }
  const sy = Math.sin(me.yaw);
  const cy = Math.cos(me.yaw);
  const wishX = ix * cy + iz * sy;
  const wishZ = -ix * sy + iz * cy;
  me.vx = wishX * speed;
  me.vz = wishZ * speed;

  if (me.grounded && keys.has(' ')) {
    me.vy = playerCfg.jump;
    me.grounded = false;
  }
  me.vy -= playerCfg.gravity * dt;

  const vel = { x: me.vx, y: me.vy, z: me.vz };
  let x = me.x + vel.x * dt;
  let y = me.y;
  let z = me.z;
  ({ x, y, z } = resolveAxis(x, y, z, 0, vel));
  z += vel.z * dt;
  ({ x, y, z } = resolveAxis(x, y, z, 2, vel));
  y += vel.y * dt;
  const resY = resolveAxis(x, y, z, 1, vel);
  x = resY.x;
  y = resY.y;
  z = resY.z;
  me.grounded = resY.grounded;
  me.vx = vel.x;
  me.vy = vel.y;
  me.vz = vel.z;

  const b = arena.bounds;
  me.x = clamp(x, b.min[0] + playerCfg.radius, b.max[0] - playerCfg.radius);
  me.y = clamp(y, b.min[1], b.max[1] - playerCfg.height);
  me.z = clamp(z, b.min[2] + playerCfg.radius, b.max[2] - playerCfg.radius);
  applyPads();
}

function applySpawn(spawn) {
  if (!spawn || spawn.length < 3) return;
  me.x = spawn[0];
  me.y = spawn[1];
  me.z = spawn[2];
  if (spawn[3] != null) me.yaw = spawn[3];
  me.pitch = 0;
  me.vx = 0;
  me.vy = 0;
  me.vz = 0;
  me.alive = true;
  me.hp = 100;
  me.grounded = true;
  me.spawnProtUntil = performance.now() + 1500;
  padLatch.clear();
  updateHp();
}

function updateHp() {
  hpEl.textContent = String(Math.max(0, Math.round(me.hp)));
  hpEl.classList.toggle('low', me.hp <= 28);
}

function pushFeed(html) {
  feed.unshift({ html, t: performance.now() });
  if (feed.length > 6) feed.pop();
  feedEl.innerHTML = feed.map((r) => `<div class="row">${r.html}</div>`).join('');
}

function nameOf(id) {
  if (id === me.id) return me.name;
  const p = roster.get(id);
  return p ? p.name : '#' + id;
}

function showBanner(text, blood) {
  bannerEl.textContent = text;
  bannerEl.classList.toggle('blood', !!blood);
  bannerEl.classList.add('show');
  bannerTimer = performance.now() + 2200;
}

function renderBoard() {
  const rows = [...roster.values()].sort((a, b) => {
    if (b.kills !== a.kills) return b.kills - a.kills;
    if (b.wins !== a.wins) return b.wins - a.wins;
    return a.id - b.id;
  });
  const rnd = round.scores?.round ?? 1;
  const body = rows
    .map((p) => {
      const meRow = p.id === me.id ? ' class="me"' : '';
      return `<tr${meRow}><td>${esc(p.name)}</td><td class="n">${p.kills}</td><td class="n">${p.deaths}</td><td class="n">${p.wins}</td></tr>`;
    })
    .join('');
  boardEl.innerHTML = `<h2>FRAG BOARD · R${rnd}</h2><table><thead><tr><th>NAME</th><th class="n">K</th><th class="n">D</th><th class="n">W</th></tr></thead><tbody>${body}</tbody></table>`;
}

function esc(s) {
  return String(s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function spawnTracer(o, d, local) {
  const dir = new THREE.Vector3(d[0], d[1], d[2]).normalize();
  const start = new THREE.Vector3(o[0], o[1], o[2]).addScaledVector(dir, local ? 0.4 : 0);
  const end = start.clone().addScaledVector(dir, RANGE);
  const geo = new THREE.BufferGeometry().setFromPoints([start, end]);
  const mat = new THREE.LineBasicMaterial({
    color: local ? 0xfff1a0 : 0xe6c12a,
    transparent: true,
    opacity: 0.95,
  });
  const line = new THREE.Line(geo, mat);
  scene.add(line);
  tracers.push({ line, geo, mat, born: performance.now() });
}

function pruneTracers(now) {
  for (let i = tracers.length - 1; i >= 0; i--) {
    const tr = tracers[i];
    const age = now - tr.born;
    if (age > 180) {
      scene.remove(tr.line);
      tr.geo.dispose();
      tr.mat.dispose();
      tracers.splice(i, 1);
    } else {
      tr.mat.opacity = 1 - age / 180;
    }
  }
}

function sampleRemote(id, t) {
  if (snapBuf.length === 0) return null;
  if (snapBuf.length === 1 || t <= snapBuf[0].t) return snapBuf[0].states.get(id) || null;
  const last = snapBuf[snapBuf.length - 1];
  if (t >= last.t) return last.states.get(id) || null;
  let i = 1;
  while (i < snapBuf.length && snapBuf[i].t < t) i++;
  const a = snapBuf[i - 1];
  const b = snapBuf[i];
  const sa = a.states.get(id);
  const sb = b.states.get(id);
  if (!sa) return sb || null;
  if (!sb) return sa;
  const dx = sb.x - sa.x;
  const dy = sb.y - sa.y;
  const dz = sb.z - sa.z;
  if (dx * dx + dy * dy + dz * dz > 16) return sb;
  const f = (t - a.t) / Math.max(1, b.t - a.t);
  return {
    x: lerp(sa.x, sb.x, f),
    y: lerp(sa.y, sb.y, f),
    z: lerp(sa.z, sb.z, f),
    yaw: lerpAng(sa.yaw, sb.yaw, f),
    pitch: lerp(sa.pitch, sb.pitch, f),
    hp: sb.hp,
    alive: sb.alive,
  };
}

function updateRemotes() {
  const t = serverNow() - INTERP_MS;
  for (const [id, mesh] of remotes) {
    const s = sampleRemote(id, t);
    const rec = roster.get(id);
    if (!s || (rec && rec.alive === false && s.alive === false)) {
      if (rec && !rec.alive) mesh.visible = false;
      if (!s) continue;
    }
    mesh.visible = !!(s.alive);
    mesh.position.set(s.x, s.y, s.z);
    mesh.rotation.y = s.yaw;
    if (rec) {
      rec.x = s.x;
      rec.y = s.y;
      rec.z = s.z;
    }
  }
}

function updateTimer() {
  const phase = (round.phase || 'warmup').toUpperCase();
  if (round.endsAt > 0) {
    const left = Math.max(0, Math.ceil((round.endsAt - serverNow()) / 1000));
    const m = String((left / 60) | 0);
    const s = String(left % 60).padStart(2, '0');
    timerEl.textContent = `${phase} ${m}:${s}`;
  } else {
    timerEl.textContent = phase;
  }
}

function shoot() {
  if (!joined || !me.alive || !locked) return;
  const now = performance.now();
  if (now < me.spawnProtUntil) return;
  if (now - lastShot < FIRE_MS) return;
  lastShot = now;
  const o = eyePos();
  const d = lookDir();
  const len = Math.hypot(d[0], d[1], d[2]);
  if (len < 1e-5) return;
  d[0] /= len;
  d[1] /= len;
  d[2] /= len;
  send({ t: 'shoot', o, d });
  spawnTracer(o, d, true);
  gunKick = 0.08;
}

function onWelcome(msg) {
  me.id = msg.id;
  joined = true;
  joinSent = true;
  syncClock(msg.now);
  if (msg.round) applyRound(msg.round, true);
  roster.clear();
  for (const id of [...remotes.keys()]) dropRemote(id);
  for (const p of msg.players || []) upsertPlayer(p);
  const welcomeStates = new Map();
  for (const p of msg.players || []) {
    welcomeStates.set(p.id, {
      id: p.id,
      x: p.x,
      y: p.y,
      z: p.z,
      yaw: p.yaw,
      pitch: p.pitch,
      hp: p.hp,
      alive: p.alive,
    });
  }
  snapBuf.length = 0;
  snapBuf.push({ t: msg.now || serverNow(), states: welcomeStates });
  applySpawn(msg.spawn);
  overlay.classList.add('playing');
  overlay.classList.remove('hidden');
  view.requestPointerLock();
  showBanner(round.phase === 'live' ? 'FIGHT' : round.phase.toUpperCase());
  updateHp();
  renderBoard();
}

function applyRound(r, silent) {
  const prev = round.phase;
  round = {
    phase: r.phase,
    endsAt: r.endsAt || 0,
    scores: r.scores || { round: 1, wins: [] },
    leader: r.leader ?? null,
  };
  if (Array.isArray(round.scores.wins)) {
    for (const row of round.scores.wins) {
      const rec = roster.get(row.id);
      if (rec) {
        rec.wins = row.wins;
        rec.kills = row.kills;
        rec.deaths = row.deaths;
        rec.name = row.name || rec.name;
      } else {
        roster.set(row.id, {
          id: row.id,
          name: row.name,
          color: '#888',
          x: 0,
          y: 0,
          z: 0,
          yaw: 0,
          pitch: 0,
          hp: 100,
          kills: row.kills,
          deaths: row.deaths,
          wins: row.wins,
          alive: true,
        });
      }
      if (row.id === me.id) {
        me.kills = row.kills;
        me.deaths = row.deaths;
        me.wins = row.wins;
      }
    }
  }
  renderBoard();
  if (!silent && r.phase !== prev) {
    if (r.phase === 'live') showBanner('FIGHT');
    else if (r.phase === 'intermission') showBanner('ROUND OVER', true);
    else showBanner('WARMUP');
  }
}

function onMessage(ev) {
  let msg;
  try {
    msg = JSON.parse(ev.data);
  } catch {
    return;
  }
  if (!msg || typeof msg.t !== 'string') return;
  switch (msg.t) {
    case 'welcome':
      onWelcome(msg);
      break;
    case 'joined':
      if (msg.player) upsertPlayer(msg.player);
      renderBoard();
      break;
    case 'left':
      roster.delete(msg.id);
      dropRemote(msg.id);
      renderBoard();
      break;
    case 'snapshot': {
      if (Number.isFinite(msg.now)) syncClock(msg.now);
      const states = new Map();
      for (const p of msg.players || []) {
        states.set(p.id, p);
        const rec = roster.get(p.id);
        if (rec) {
          rec.hp = p.hp;
          rec.alive = p.alive;
        }
        if (p.id === me.id) {
          me.hp = p.hp;
          if (me.alive && !p.alive) me.alive = false;
          if (!me.alive && p.alive) me.alive = true;
          updateHp();
        }
      }
      snapBuf.push({ t: msg.now || serverNow(), states });
      while (snapBuf.length > 12) snapBuf.shift();
      break;
    }
    case 'shoot':
      if (msg.id !== me.id && msg.o && msg.d) spawnTracer(msg.o, msg.d, false);
      break;
    case 'hit': {
      const rec = roster.get(msg.id);
      if (rec) rec.hp = msg.hp;
      if (msg.id === me.id) {
        me.hp = msg.hp;
        updateHp();
        dmgEl.classList.add('flash');
        dmgTimer = performance.now() + 140;
      }
      if (msg.by === me.id) {
        hitEl.classList.add('on');
        hitTimer = performance.now() + 90;
      }
      break;
    }
    case 'kill': {
      const victim = roster.get(msg.id);
      const killer = roster.get(msg.by);
      if (victim) {
        victim.alive = false;
        victim.deaths = msg.victimDeaths;
        victim.hp = 0;
      }
      if (killer) killer.kills = msg.killerKills;
      if (msg.id === me.id) {
        me.alive = false;
        me.deaths = msg.victimDeaths;
        me.hp = 0;
        me.vx = 0;
        me.vz = 0;
        updateHp();
        dmgEl.classList.add('flash');
        dmgTimer = performance.now() + 280;
      }
      if (msg.by === me.id) {
        me.kills = msg.killerKills;
        hitEl.classList.add('on');
        hitTimer = performance.now() + 140;
      }
      pushFeed(`<b>${esc(nameOf(msg.by))}</b> fragged <em>${esc(nameOf(msg.id))}</em>`);
      renderBoard();
      break;
    }
    case 'respawn': {
      const rec = roster.get(msg.id);
      if (rec) {
        rec.alive = true;
        rec.hp = 100;
        if (msg.spawn) {
          rec.x = msg.spawn[0];
          rec.y = msg.spawn[1];
          rec.z = msg.spawn[2];
          rec.yaw = msg.spawn[3] || rec.yaw;
        }
      }
      if (msg.id === me.id) applySpawn(msg.spawn);
      if (msg.spawn && snapBuf.length) {
        const last = snapBuf[snapBuf.length - 1];
        last.states.set(msg.id, {
          id: msg.id,
          x: msg.spawn[0],
          y: msg.spawn[1],
          z: msg.spawn[2],
          yaw: msg.spawn[3] || 0,
          pitch: 0,
          hp: 100,
          alive: true,
        });
      }
      break;
    }
    case 'round':
      applyRound(msg, false);
      break;
    case 'pong':
      if (Number.isFinite(msg.ts)) {
        pingMs = Math.max(0, Date.now() - msg.ts);
        pingEl.textContent = pingMs + 'ms';
      }
      break;
    default:
      break;
  }
}

function connect() {
  const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
  const socket = new WebSocket(`${proto}//${location.host}/ws`);
  ws = socket;
  socket.addEventListener('open', () => {
    send({ t: 'join', name: me.name });
    joinSent = true;
  });
  socket.addEventListener('message', onMessage);
  socket.addEventListener('close', () => {
    if (ws !== socket) return;
    joined = false;
    if (!reconnectUsed) {
      reconnectUsed = true;
      setTimeout(() => {
        if (ws === socket || !ws || ws.readyState > 1) connect();
      }, 1500);
    }
  });
}

function tryJoin() {
  const name = (nickEl.value || defaultNick).trim().slice(0, 16) || defaultNick;
  me.name = name;
  nickEl.value = name;
  if (ws && (ws.readyState === 0 || ws.readyState === 1)) {
    if (ws.readyState === 1 && !joinSent) send({ t: 'join', name: me.name });
    return;
  }
  connect();
}

function onKey(e, down) {
  const k = e.key.length === 1 ? e.key.toLowerCase() : e.key.toLowerCase();
  if (k === 'tab') {
    e.preventDefault();
    showBoard = down;
    boardEl.classList.toggle('open', showBoard);
    if (down) renderBoard();
    return;
  }
  if (down && k === 'enter' && !joined) {
    e.preventDefault();
    tryJoin();
    return;
  }
  if (down && k === 'r' && joined) {
    overlay.classList.add('hidden');
  }
  if (k === ' ') e.preventDefault();
  if (k === 'shift') {
    if (down) keys.add('shift');
    else keys.delete('shift');
    return;
  }
  if ('wasd '.includes(k) || k === 'w' || k === 'a' || k === 's' || k === 'd') {
    if (down) keys.add(k);
    else keys.delete(k);
  }
}

function resize() {
  if (!renderer) return;
  const w = innerWidth;
  const h = innerHeight;
  camera.aspect = w / h;
  camera.updateProjectionMatrix();
  renderer.setSize(w, h, false);
}

function preJoinCam(t) {
  const ang = t * 0.12;
  camera.position.set(Math.sin(ang) * 22, 11, Math.cos(ang) * 22);
  camera.lookAt(0, 1.2, 0);
}

function frame() {
  requestAnimationFrame(frame);
  const dt = Math.min(0.05, clock.getDelta());
  const now = performance.now();

  if (joined) simulate(dt);
  else preJoinCam(now * 0.001);

  if (joined) {
    camera.rotation.order = 'YXZ';
    camera.rotation.y = me.yaw;
    camera.rotation.x = me.pitch;
    camera.position.set(me.x, me.y + EYE, me.z);
    const moving = me.alive && (keys.has('w') || keys.has('a') || keys.has('s') || keys.has('d'));
    if (moving && me.grounded) bob += dt * 10;
    const sway = moving ? Math.sin(bob) : 0;
    gun.visible = me.alive;
    gun.position.set(0.24 + sway * 0.012, -0.22 + Math.abs(Math.cos(bob)) * (moving ? 0.014 : 0) - gunKick, -0.42 - gunKick * 1.4);
    gunKick = Math.max(0, gunKick - dt * 0.55);
  }

  const pulse = 0.75 + Math.sin(now * 0.008) * 0.25;
  for (const m of padMats) m.emissiveIntensity = pulse;
  if (sun) sun.intensity = 0.82 + Math.sin(now * 0.0004) * 0.04;

  updateRemotes();
  pruneTracers(now);
  updateTimer();

  if (bannerTimer && now > bannerTimer) {
    bannerEl.classList.remove('show');
    bannerTimer = 0;
  }
  if (hitTimer && now > hitTimer) {
    hitEl.classList.remove('on');
    hitTimer = 0;
  }
  if (dmgTimer && now > dmgTimer) {
    dmgEl.classList.remove('flash');
    dmgTimer = 0;
  }
  for (let i = feed.length - 1; i >= 0; i--) {
    if (now - feed[i].t > 5000) {
      feed.splice(i, 1);
      feedEl.innerHTML = feed.map((r) => `<div class="row">${r.html}</div>`).join('');
    }
  }

  if (joined && me.alive && ws && ws.readyState === 1) {
    if (now - lastState >= 1000 / STATE_HZ) {
      lastState = now;
      send({ t: 'state', x: me.x, y: me.y, z: me.z, yaw: me.yaw, pitch: me.pitch });
    }
  }
  if (joined && ws && ws.readyState === 1 && now - lastPingAt >= PING_MS) {
    lastPingAt = now;
    send({ t: 'ping', ts: Date.now() });
  }

  renderer.render(scene, camera);
}

async function boot() {
  const res = await fetch('/arena.json');
  arena = await res.json();
  playerCfg = arena.player;
  boxes = arena.boxes || [];

  renderer = new THREE.WebGLRenderer({ canvas: view, antialias: false, alpha: false });
  renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
  renderer.setSize(innerWidth, innerHeight, false);
  renderer.setClearColor(0x1a1e18, 1);
  renderer.outputColorSpace = THREE.SRGBColorSpace;

  scene = new THREE.Scene();
  scene.background = new THREE.Color(0x1a1e18);
  scene.fog = new THREE.Fog(0x1a1e18, 18, 74);

  camera = new THREE.PerspectiveCamera(82, innerWidth / innerHeight, 0.05, 200);
  camera.rotation.order = 'YXZ';

  scene.add(new THREE.HemisphereLight(0x8a9470, 0x2a2016, 0.72));
  sun = new THREE.DirectionalLight(0xf0e2b8, 0.86);
  sun.position.set(18, 28, 10);
  scene.add(sun);
  const fill = new THREE.DirectionalLight(0x6b3a2a, 0.18);
  fill.position.set(-12, 8, -16);
  scene.add(fill);

  for (const b of boxes) addBoxMesh(b);
  for (const p of arena.pads || []) addPad(p);

  gun = buildGun();
  camera.add(gun);
  scene.add(camera);
  gun.visible = false;

  clock = new THREE.Clock();
  resize();
  requestAnimationFrame(frame);
}

enterBtn.addEventListener('click', tryJoin);
nickEl.addEventListener('keydown', (e) => {
  if (e.key === 'Enter') {
    e.preventDefault();
    tryJoin();
  }
});
window.addEventListener('keydown', (e) => onKey(e, true));
window.addEventListener('keyup', (e) => onKey(e, false));
window.addEventListener('blur', () => keys.clear());
window.addEventListener('resize', resize);

view.addEventListener('click', () => {
  if (joined) view.requestPointerLock();
});
overlay.addEventListener('click', (e) => {
  if (joined && !e.target.closest('#nick') && !e.target.closest('#enter')) {
    view.requestPointerLock();
  }
});
document.addEventListener('pointerlockchange', () => {
  locked = document.pointerLockElement === view;
  overlay.classList.toggle('locked', locked);
  if (locked) overlay.classList.add('playing');
});
document.addEventListener('mousemove', (e) => {
  if (!locked) return;
  me.yaw -= e.movementX * 0.0022;
  me.pitch -= e.movementY * 0.0022;
  me.pitch = clamp(me.pitch, -1.45, 1.45);
});
document.addEventListener('mousedown', (e) => {
  if (e.button === 0 && joined && locked) shoot();
});

boot().catch((err) => {
  timerEl.textContent = 'MAP FAIL';
  console.error(err);
});
