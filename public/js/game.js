import * as THREE from 'three';

const EYE = 1.52;
const INTERP_MS = 80;
const STATE_HZ = 40;
const PING_MS = 2000;

const WEAPONS = [
  { id: 0, name: 'MG', dmg: 12, fireMs: 90, range: 48, sfx: 'mg', tracer: 0xffc84a },
  { id: 1, name: 'SG', dmg: 64, fireMs: 750, range: 16, sfx: 'sg', tracer: 0xff6a2a },
  { id: 2, name: 'LG', dmg: 18, fireMs: 55, range: 26, sfx: 'lg', tracer: 0xfff14a },
  { id: 3, name: 'RG', dmg: 80, fireMs: 1400, range: 90, sfx: 'rg', tracer: 0x6ec8ff },
];

const SFX_FILES = ['mg', 'sg', 'lg', 'rg', 'hit', 'hurt', 'death', 'pickup', 'jump', 'pad', 'fight', 'roundover'];

const view = document.getElementById('view');
const overlay = document.getElementById('overlay');
const nickEl = document.getElementById('nick');
const enterBtn = document.getElementById('enter');
const hpEl = document.getElementById('hp');
const ammoEl = document.getElementById('ammo');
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
const sfxBank = {};

let arena = null;
let boxes = [];
let pads = [];
let playerCfg = null;
let weaponPads = [];

let renderer, scene, camera, gun, clock;
let sun = null;
let padMats = [];
let pickupMats = [];
let fpGuns = [];
let muted = false;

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
  w: 0,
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

function weaponOf(id) {
  const w = id | 0;
  return WEAPONS[w] || WEAPONS[0];
}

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

function lambert(color, emissive, intensity) {
  return new THREE.MeshLambertMaterial({
    color,
    emissive: emissive || 0x000000,
    emissiveIntensity: intensity || 0,
  });
}

function boxMesh(sx, sy, sz, material, x, y, z) {
  const m = new THREE.Mesh(new THREE.BoxGeometry(sx, sy, sz), material);
  m.position.set(x || 0, y || 0, z || 0);
  return m;
}

function loadSfx() {
  for (const name of SFX_FILES) {
    const pool = [];
    for (let i = 0; i < 4; i++) {
      const a = new Audio('/sfx/' + name + '.mp3');
      a.preload = 'auto';
      a.addEventListener('error', () => {
        a._missing = true;
      });
      pool.push(a);
    }
    sfxBank[name] = { i: 0, pool };
  }
}

function playSfx(name) {
  if (muted || !name) return;
  const bank = sfxBank[name];
  if (!bank) return;
  const clip = bank.pool[bank.i];
  bank.i = (bank.i + 1) % bank.pool.length;
  if (!clip || clip._missing) return;
  try {
    clip.currentTime = 0;
    const p = clip.play();
    if (p && typeof p.catch === 'function') p.catch(() => {});
  } catch {
    /* missing or blocked audio must not throw */
  }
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

function buildMgMesh() {
  const g = new THREE.Group();
  const steel = lambert(0x3a3e38);
  const dark = lambert(0x1c1e1a);
  const grip = lambert(0x4a3224);
  const mag = lambert(0x2a2c26);
  g.add(boxMesh(0.09, 0.1, 0.38, steel, 0, 0.02, -0.08));
  g.add(boxMesh(0.07, 0.07, 0.22, dark, 0, 0.03, -0.34));
  g.add(boxMesh(0.035, 0.035, 0.28, steel, 0, 0.035, -0.54));
  g.add(boxMesh(0.05, 0.16, 0.08, mag, 0.01, -0.1, -0.06));
  g.add(boxMesh(0.055, 0.12, 0.08, grip, 0, -0.1, 0.08));
  g.add(boxMesh(0.07, 0.08, 0.16, grip, 0, -0.02, 0.2));
  g.add(boxMesh(0.014, 0.05, 0.04, dark, 0, 0.09, -0.18));
  g.add(boxMesh(0.08, 0.02, 0.12, dark, 0, 0.08, -0.02));
  return g;
}

function buildSgMesh() {
  const g = new THREE.Group();
  const wood = lambert(0x6b3a22);
  const steel = lambert(0x4a4640);
  const dark = lambert(0x22201c);
  const brass = lambert(0xb8862a, 0x5a3a08, 0.35);
  g.add(boxMesh(0.1, 0.1, 0.28, steel, 0, 0.01, -0.06));
  g.add(boxMesh(0.08, 0.08, 0.22, dark, 0, 0.0, -0.28));
  g.add(boxMesh(0.11, 0.11, 0.1, brass, 0, 0.01, -0.4));
  g.add(boxMesh(0.07, 0.07, 0.2, wood, 0, -0.02, 0.16));
  g.add(boxMesh(0.09, 0.14, 0.08, wood, 0, -0.08, 0.26));
  g.add(boxMesh(0.05, 0.05, 0.2, steel, 0, -0.05, -0.2));
  g.add(boxMesh(0.12, 0.04, 0.08, dark, 0, 0.07, -0.1));
  return g;
}

function buildLgMesh() {
  const g = new THREE.Group();
  const body = lambert(0x2c3220);
  const shaft = lambert(0xe6c12a, 0xa88810, 1.15);
  const coil = lambert(0xfff18a, 0xc4a020, 1.4);
  const grip = lambert(0x3a2a16);
  g.add(boxMesh(0.08, 0.09, 0.22, body, 0, 0.01, 0.02));
  g.add(boxMesh(0.03, 0.03, 0.72, shaft, 0, 0.03, -0.42));
  g.add(boxMesh(0.07, 0.07, 0.04, coil, 0, 0.03, -0.22));
  g.add(boxMesh(0.07, 0.07, 0.04, coil, 0, 0.03, -0.36));
  g.add(boxMesh(0.07, 0.07, 0.04, coil, 0, 0.03, -0.5));
  g.add(boxMesh(0.07, 0.07, 0.04, coil, 0, 0.03, -0.64));
  g.add(boxMesh(0.05, 0.12, 0.07, grip, 0, -0.09, 0.08));
  g.add(boxMesh(0.04, 0.04, 0.08, shaft, 0, 0.08, -0.08));
  return g;
}

function buildRgMesh() {
  const g = new THREE.Group();
  const dark = lambert(0x16181c);
  const steel = lambert(0x2a3038);
  const slit = lambert(0x6ec8ff, 0x245888, 1.3);
  const cap = lambert(0x1c1410);
  g.add(boxMesh(0.08, 0.08, 0.3, steel, 0, 0.02, 0.02));
  g.add(boxMesh(0.045, 0.045, 0.88, dark, 0, 0.03, -0.52));
  g.add(boxMesh(0.018, 0.018, 0.86, slit, 0, 0.055, -0.52));
  g.add(boxMesh(0.1, 0.1, 0.12, cap, 0, 0.02, 0.18));
  g.add(boxMesh(0.05, 0.13, 0.07, dark, 0, -0.08, 0.08));
  g.add(boxMesh(0.06, 0.03, 0.1, slit, 0, 0.09, -0.08));
  g.add(boxMesh(0.03, 0.03, 0.06, steel, 0, 0.03, -0.96));
  return g;
}

function buildWeaponMesh(w) {
  if (w === 1) return buildSgMesh();
  if (w === 2) return buildLgMesh();
  if (w === 3) return buildRgMesh();
  return buildMgMesh();
}

function buildFpRig() {
  const rig = new THREE.Group();
  fpGuns = [0, 1, 2, 3].map((w) => {
    const mesh = buildWeaponMesh(w);
    mesh.visible = w === 0;
    rig.add(mesh);
    return mesh;
  });
  rig.position.set(0.24, -0.22, -0.42);
  return rig;
}

function buildHeldWeapon(w) {
  const g = buildWeaponMesh(w);
  g.scale.setScalar(0.55);
  g.rotation.y = 0;
  g.rotation.x = 0.08;
  return g;
}

function buildPickupMesh(w) {
  const g = new THREE.Group();
  const glow = [0xffc84a, 0xff6a2a, 0xfff14a, 0x6ec8ff][w] || 0xffc84a;
  const baseMat = lambert(0x241c12, glow, 0.7);
  const ringMat = lambert(glow, glow, 1.05);
  const base = new THREE.Mesh(new THREE.CylinderGeometry(0.46, 0.54, 0.1, 8), baseMat);
  const ring = new THREE.Mesh(new THREE.CylinderGeometry(0.3, 0.3, 0.06, 8), ringMat);
  ring.position.y = 0.06;
  const icon = buildWeaponMesh(w);
  icon.scale.setScalar(1.15);
  icon.position.y = 0.46;
  icon.rotation.y = 0.4;
  const light = new THREE.PointLight(glow, 1.15, 6.5, 2);
  light.position.y = 0.55;
  g.add(base, ring, icon, light);
  pickupMats.push(baseMat, ringMat);
  g.userData.icon = icon;
  return g;
}

function setLocalWeapon(w) {
  const id = clamp(w | 0, 0, 3);
  me.w = id;
  for (let i = 0; i < fpGuns.length; i++) fpGuns[i].visible = i === id;
  updateAmmo();
}

function setRemoteWeapon(root, w) {
  if (!root || !root.userData.held) return;
  const id = clamp(w | 0, 0, 3);
  root.userData.w = id;
  const kids = root.userData.held.children;
  for (let i = 0; i < kids.length; i++) kids[i].visible = i === id;
}

function clearWeaponPads() {
  for (const pad of weaponPads) {
    scene.remove(pad.root);
    pad.root.traverse((o) => {
      if (o.geometry) o.geometry.dispose();
      if (o.material) {
        if (Array.isArray(o.material)) o.material.forEach((m) => m.dispose && m.dispose());
        else if (o.material.dispose) o.material.dispose();
      }
    });
  }
  weaponPads = [];
  pickupMats = [];
}

function buildWeaponPads(spawns, up) {
  clearWeaponPads();
  (spawns || []).forEach((s, i) => {
    const w = clamp(s.w | 0, 1, 3);
    const root = buildPickupMesh(w);
    const y = Number.isFinite(s.y) ? s.y : 0.55;
    root.position.set(s.x, y, s.z);
    const available = !up || up[i] !== 0;
    root.visible = available;
    scene.add(root);
    weaponPads.push({ root, w, y, phase: i * 0.9, up: available });
  });
}

function setWeaponPad(i, up) {
  const pad = weaponPads[i];
  if (!pad) return;
  pad.up = !!up;
  pad.root.visible = !!up;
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
  const mat = lambert(color);
  const dark = lambert(0x1a1612);
  const shade = lambert(0x2a241c);
  const root = new THREE.Group();

  const torso = boxMesh(0.56, 0.68, 0.34, mat, 0, 1.06, 0);
  const head = boxMesh(0.34, 0.32, 0.32, mat, 0, 1.58, 0);
  const visor = boxMesh(0.3, 0.1, 0.12, dark, 0, 1.58, -0.14);
  const legL = boxMesh(0.18, 0.72, 0.2, shade, -0.14, 0.36, 0);
  const legR = boxMesh(0.18, 0.72, 0.2, shade, 0.14, 0.36, 0);
  const tag = makeLabel(player.name, player.color);
  tag.position.y = 2.08;

  const hand = new THREE.Group();
  hand.position.set(0.36, 1.08, -0.26);
  const held = new THREE.Group();
  for (let w = 0; w < 4; w++) {
    const gunMesh = buildHeldWeapon(w);
    gunMesh.visible = w === (player.w || 0);
    held.add(gunMesh);
  }
  hand.add(held);

  root.add(torso, head, visor, legL, legR, tag, hand);
  root.position.set(player.x || 0, player.y || 0, player.z || 0);
  root.rotation.y = player.yaw || 0;
  root.userData = { mat, tag, visor, held, w: player.w || 0 };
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
    w: Number.isFinite(p.w) ? p.w : prev.w ?? 0,
  };
  roster.set(p.id, rec);
  if (p.id === me.id) {
    me.hp = rec.hp;
    me.alive = rec.alive;
    me.kills = rec.kills;
    me.deaths = rec.deaths;
    me.wins = rec.wins;
    me.color = rec.color;
    if (Number.isFinite(p.w)) setLocalWeapon(p.w);
    updateHp();
  } else if (!remotes.has(p.id)) {
    buildRemote(rec);
  } else {
    const mesh = remotes.get(p.id);
    mesh.userData.mat.color.setHex(hexColor(rec.color));
    refreshLabel(mesh.userData.tag, rec.name, rec.color);
    if (Number.isFinite(p.w)) setRemoteWeapon(mesh, p.w);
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
      playSfx('pad');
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
    playSfx('jump');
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
  setLocalWeapon(0);
  updateHp();
}

function updateHp() {
  hpEl.textContent = String(Math.max(0, Math.round(me.hp)));
  hpEl.classList.toggle('low', me.hp <= 28);
}

function updateAmmo() {
  if (!ammoEl) return;
  ammoEl.textContent = weaponOf(me.w).name;
  ammoEl.classList.toggle('muted', muted);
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

function spawnTracer(o, d, local, w) {
  const wep = weaponOf(w);
  const dir = new THREE.Vector3(d[0], d[1], d[2]).normalize();
  const start = new THREE.Vector3(o[0], o[1], o[2]).addScaledVector(dir, local ? 0.4 : 0);
  const end = start.clone().addScaledVector(dir, wep.range);
  const geo = new THREE.BufferGeometry().setFromPoints([start, end]);
  const mat = new THREE.LineBasicMaterial({
    color: local ? 0xfff1a0 : wep.tracer,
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
    w: Number.isFinite(sb.w) ? sb.w : sa.w,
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
    mesh.visible = !!s.alive;
    mesh.position.set(s.x, s.y, s.z);
    mesh.rotation.y = s.yaw;
    if (Number.isFinite(s.w)) setRemoteWeapon(mesh, s.w);
    if (rec) {
      rec.x = s.x;
      rec.y = s.y;
      rec.z = s.z;
      if (Number.isFinite(s.w)) rec.w = s.w;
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
  const wep = weaponOf(me.w);
  if (now - lastShot < wep.fireMs) return;
  lastShot = now;
  const o = eyePos();
  const d = lookDir();
  const len = Math.hypot(d[0], d[1], d[2]);
  if (len < 1e-5) return;
  d[0] /= len;
  d[1] /= len;
  d[2] /= len;
  send({ t: 'shoot', o, d });
  spawnTracer(o, d, true, me.w);
  playSfx(wep.sfx);
  gunKick = me.w === 1 ? 0.14 : me.w === 3 ? 0.16 : 0.08;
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
      w: p.w || 0,
    });
  }
  snapBuf.length = 0;
  snapBuf.push({ t: msg.now || serverNow(), states: welcomeStates });
  applySpawn(msg.spawn);
  const self = (msg.players || []).find((p) => p.id === msg.id);
  if (self && Number.isFinite(self.w)) setLocalWeapon(self.w);
  else setLocalWeapon(0);
  buildWeaponPads(msg.weaponSpawns || arena.weaponSpawns || [], msg.weapons);
  overlay.classList.add('playing');
  overlay.classList.remove('hidden');
  view.requestPointerLock();
  showBanner(round.phase === 'live' ? 'FIGHT' : round.phase.toUpperCase());
  updateHp();
  updateAmmo();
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
          w: 0,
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
    if (r.phase === 'live') {
      showBanner('FIGHT');
      playSfx('fight');
    } else if (r.phase === 'intermission') {
      showBanner('ROUND OVER', true);
      playSfx('roundover');
    } else showBanner('WARMUP');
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
          if (Number.isFinite(p.w)) rec.w = p.w;
        }
        if (p.id === me.id) {
          me.hp = p.hp;
          if (me.alive && !p.alive) me.alive = false;
          if (!me.alive && p.alive) me.alive = true;
          if (Number.isFinite(p.w) && p.w !== me.w) setLocalWeapon(p.w);
          updateHp();
        } else if (Number.isFinite(p.w) && remotes.has(p.id)) {
          setRemoteWeapon(remotes.get(p.id), p.w);
        }
      }
      snapBuf.push({ t: msg.now || serverNow(), states });
      while (snapBuf.length > 12) snapBuf.shift();
      break;
    }
    case 'shoot':
      if (msg.o && msg.d) {
        if (msg.id !== me.id) {
          spawnTracer(msg.o, msg.d, false, msg.w);
          playSfx(weaponOf(msg.w).sfx);
        }
      }
      break;
    case 'hit': {
      const rec = roster.get(msg.id);
      if (rec) rec.hp = msg.hp;
      if (msg.id === me.id) {
        me.hp = msg.hp;
        updateHp();
        dmgEl.classList.add('flash');
        dmgTimer = performance.now() + 140;
        playSfx('hurt');
      }
      if (msg.by === me.id) {
        hitEl.classList.add('on');
        hitTimer = performance.now() + 90;
        playSfx('hit');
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
        victim.w = 0;
      }
      if (killer) killer.kills = msg.killerKills;
      if (msg.id === me.id) {
        me.alive = false;
        me.deaths = msg.victimDeaths;
        me.hp = 0;
        me.vx = 0;
        me.vz = 0;
        setLocalWeapon(0);
        updateHp();
        dmgEl.classList.add('flash');
        dmgTimer = performance.now() + 280;
      }
      if (msg.by === me.id) {
        me.kills = msg.killerKills;
        hitEl.classList.add('on');
        hitTimer = performance.now() + 140;
      }
      if (remotes.has(msg.id)) setRemoteWeapon(remotes.get(msg.id), 0);
      playSfx('death');
      pushFeed(`<b>${esc(nameOf(msg.by))}</b> fragged <em>${esc(nameOf(msg.id))}</em>`);
      renderBoard();
      break;
    }
    case 'respawn': {
      const rec = roster.get(msg.id);
      if (rec) {
        rec.alive = true;
        rec.hp = 100;
        rec.w = 0;
        if (msg.spawn) {
          rec.x = msg.spawn[0];
          rec.y = msg.spawn[1];
          rec.z = msg.spawn[2];
          rec.yaw = msg.spawn[3] || rec.yaw;
        }
      }
      if (msg.id === me.id) applySpawn(msg.spawn);
      if (remotes.has(msg.id)) setRemoteWeapon(remotes.get(msg.id), 0);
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
          w: 0,
        });
      }
      break;
    }
    case 'weapon': {
      setWeaponPad(msg.i, false);
      const rec = roster.get(msg.id);
      if (rec && Number.isFinite(msg.w)) rec.w = msg.w;
      if (msg.id === me.id && Number.isFinite(msg.w)) {
        setLocalWeapon(msg.w);
        playSfx('pickup');
      } else if (remotes.has(msg.id) && Number.isFinite(msg.w)) {
        setRemoteWeapon(remotes.get(msg.id), msg.w);
      }
      break;
    }
    case 'weaponup':
      setWeaponPad(msg.i, true);
      break;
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
  if (down && k === 'm' && document.activeElement !== nickEl) {
    muted = !muted;
    updateAmmo();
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
  for (const m of pickupMats) m.emissiveIntensity = 0.55 + pulse * 0.7;
  for (const pad of weaponPads) {
    if (!pad.root.visible) continue;
    pad.root.rotation.y += dt * 1.35;
    pad.root.position.y = pad.y + Math.sin(now * 0.004 + pad.phase) * 0.08;
    if (pad.root.userData.icon) pad.root.userData.icon.rotation.y += dt * 1.8;
  }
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
  loadSfx();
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

  gun = buildFpRig();
  camera.add(gun);
  scene.add(camera);
  gun.visible = false;
  setLocalWeapon(0);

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
