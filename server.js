const http = require('http');
const fs = require('fs');
const path = require('path');
const express = require('express');
const compression = require('compression');
const { WebSocketServer } = require('ws');

const TICK_MS = 50;
const MAX_HP = 100;
const RESPAWN_MS = 2000;
const SPAWN_PROT_MS = 1500;
const ROUND_MS = 120000;
const INTERMISSION_MS = 8000;
const FRAG_LIMIT = 10;
const MAX_PLAYERS = 16;
const HIT_RADIUS = 0.55;
const PLAYER_HEIGHT = 1.72;
const IGNORE_STATE_MS = 300;
const TELEPORT_MAX = 8;
const HEARTBEAT_MS = 30000;
const WEAPON_RESPAWN_MS = 18000;
const RANGE_SLACK = 4;
const PICKUP_XZ = 1.6;

const WEAPONS = [
  { id: 0, name: 'MG', dmg: 12, fireMs: 90, range: 48 },
  { id: 1, name: 'SG', dmg: 64, fireMs: 750, range: 16 },
  { id: 2, name: 'LG', dmg: 18, fireMs: 55, range: 26 },
  { id: 3, name: 'RG', dmg: 80, fireMs: 1400, range: 90 },
];

const PALETTE = [
  '#e74c3c',
  '#3498db',
  '#2ecc71',
  '#f1c40f',
  '#9b59b6',
  '#e67e22',
  '#1abc9c',
  '#ecf0f1',
];

const arena = JSON.parse(
  fs.readFileSync(path.join(__dirname, 'public', 'arena.json'), 'utf8'),
);
const bounds = arena.bounds;
const spawns = arena.spawns;
const weaponPads = (arena.weaponSpawns || []).map((s, i) => ({
  i,
  x: s.x,
  z: s.z,
  y: s.y,
  w: s.w,
  up: true,
  upAt: 0,
}));

const players = new Map();
let nextId = 1;
let phase = 'warmup';
let endsAt = 0;
let roundNum = 1;

const app = express();
app.use(compression());
app.get('/healthz', (_req, res) => {
  res.json({ ok: true, players: players.size, phase });
});
app.use(express.static(path.join(__dirname, 'public')));

const server = http.createServer(app);
const wss = new WebSocketServer({ server, path: '/ws' });

function nowMs() {
  return Date.now();
}

function clamp(v, lo, hi) {
  return Math.max(lo, Math.min(hi, v));
}

function send(ws, t, payload) {
  if (ws.readyState === 1) ws.send(JSON.stringify({ t, ...payload }));
}

function broadcast(t, payload, except) {
  const msg = JSON.stringify({ t, ...payload });
  for (const p of players.values()) {
    if (p.ws !== except && p.ws.readyState === 1) p.ws.send(msg);
  }
}

function weaponOf(p) {
  return WEAPONS[p.w] || WEAPONS[0];
}

function weaponSpawnsPayload() {
  return weaponPads.map((pad) => ({ x: pad.x, z: pad.z, y: pad.y, w: pad.w }));
}

function weaponsAvail() {
  return weaponPads.map((pad) => (pad.up ? 1 : 0));
}

function publicPlayer(p) {
  return {
    id: p.id,
    name: p.name,
    color: p.color,
    x: p.x,
    y: p.y,
    z: p.z,
    yaw: p.yaw,
    pitch: p.pitch,
    hp: p.hp,
    kills: p.kills,
    deaths: p.deaths,
    wins: p.wins,
    alive: p.alive,
    w: p.w,
  };
}

function scoreRows() {
  return [...players.values()].map((p) => ({
    id: p.id,
    name: p.name,
    wins: p.wins,
    kills: p.kills,
    deaths: p.deaths,
  }));
}

function leaderId() {
  if (players.size === 0) return null;
  let best = null;
  for (const p of players.values()) {
    if (
      !best ||
      p.kills > best.kills ||
      (p.kills === best.kills && p.id < best.id)
    ) {
      best = p;
    }
  }
  return best ? best.id : null;
}

function roundPayload() {
  return {
    phase,
    endsAt,
    scores: { round: roundNum, wins: scoreRows() },
    leader: phase === 'warmup' ? null : leaderId(),
  };
}

function broadcastRound() {
  broadcast('round', roundPayload());
}

function sendRound(ws) {
  send(ws, 'round', roundPayload());
}

function pickColor() {
  const used = new Map();
  for (const c of PALETTE) used.set(c, 0);
  for (const p of players.values()) {
    if (used.has(p.color)) used.set(p.color, used.get(p.color) + 1);
  }
  let best = PALETTE[0];
  let bestN = Infinity;
  for (const c of PALETTE) {
    const n = used.get(c);
    if (n < bestN) {
      best = c;
      bestN = n;
    }
  }
  return best;
}

function sanitizeName(name) {
  const s = (typeof name === 'string' ? name : '')
    .replace(/[^\w \-]/g, '')
    .trim()
    .slice(0, 16);
  if (s) return s;
  return `frag${String(Math.floor(Math.random() * 90) + 10)}`;
}

function farthestSpawn(exceptId) {
  let best = spawns[0];
  let bestMin = -1;
  for (const spawn of spawns) {
    let nearest = Infinity;
    for (const p of players.values()) {
      if (!p.alive || p.id === exceptId) continue;
      const dx = p.x - spawn[0];
      const dy = p.y - spawn[1];
      const dz = p.z - spawn[2];
      const d = dx * dx + dy * dy + dz * dz;
      if (d < nearest) nearest = d;
    }
    if (nearest > bestMin) {
      bestMin = nearest;
      best = spawn;
    }
  }
  return best;
}

function placeAtSpawn(p) {
  const spawn = farthestSpawn(p.id);
  p.x = spawn[0];
  p.y = spawn[1];
  p.z = spawn[2];
  p.yaw = spawn[3] || 0;
  p.pitch = 0;
  p.hp = MAX_HP;
  p.alive = true;
  p.w = 0;
  const t = nowMs();
  p.spawnProtUntil = t + SPAWN_PROT_MS;
  p.ignoreStateUntil = t + IGNORE_STATE_MS;
  p.respawnAt = 0;
  return [p.x, p.y, p.z, p.yaw];
}

function startWarmup() {
  phase = 'warmup';
  endsAt = 0;
  broadcastRound();
}

function startLive() {
  phase = 'live';
  endsAt = nowMs() + ROUND_MS;
  broadcastRound();
}

function pickWinner() {
  if (players.size === 0) return null;
  let best = null;
  for (const p of players.values()) {
    if (
      !best ||
      p.kills > best.kills ||
      (p.kills === best.kills && p.id < best.id)
    ) {
      best = p;
    }
  }
  return best;
}

function resetForNextRound() {
  for (const p of players.values()) {
    p.kills = 0;
    p.deaths = 0;
    p.w = 0;
    const spawn = placeAtSpawn(p);
    broadcast('respawn', { id: p.id, spawn });
  }
}

function endLive() {
  if (phase !== 'live') return;
  const winner = pickWinner();
  if (winner) winner.wins += 1;
  phase = 'intermission';
  endsAt = nowMs() + INTERMISSION_MS;
  broadcastRound();
}

function finishIntermission() {
  if (phase !== 'intermission') return;
  roundNum += 1;
  resetForNextRound();
  if (players.size >= 2) startLive();
  else startWarmup();
}

function allowFire(p, t) {
  const fireMs = weaponOf(p).fireMs;
  p.fireBucket = Math.max(0, p.fireBucket - (t - p.fireAt));
  p.fireAt = t;
  if (p.fireBucket > 0) return false;
  p.fireBucket += fireMs;
  return true;
}

function tryPickup(p) {
  const r2 = PICKUP_XZ * PICKUP_XZ;
  for (const pad of weaponPads) {
    if (!pad.up) continue;
    const dx = p.x - pad.x;
    const dz = p.z - pad.z;
    if (dx * dx + dz * dz > r2) continue;
    pad.up = false;
    pad.upAt = nowMs() + WEAPON_RESPAWN_MS;
    p.w = pad.w;
    broadcast('weapon', { i: pad.i, id: p.id, w: pad.w });
    return;
  }
}

function tickWeaponPads(t) {
  for (const pad of weaponPads) {
    if (pad.up || !pad.upAt || t < pad.upAt) continue;
    pad.up = true;
    pad.upAt = 0;
    broadcast('weaponup', { i: pad.i });
  }
}

function dot(a, b) {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}

function sub(a, b) {
  return [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
}

function raySphere(o, d, c, r, maxT) {
  const m = sub(o, c);
  const b = dot(m, d);
  const disc = b * b - (dot(m, m) - r * r);
  if (disc < 0) return Infinity;
  const hit = -b - Math.sqrt(disc);
  if (hit < 0 || hit > maxT) return Infinity;
  return hit;
}

function rayCapsule(o, d, p0, p1, r, maxT) {
  const ba = sub(p1, p0);
  const oa = sub(o, p0);
  const baba = dot(ba, ba);
  const bard = dot(ba, d);
  const baoa = dot(ba, oa);
  const rdoa = dot(d, oa);
  const oaoa = dot(oa, oa);
  const a = baba - bard * bard;
  const b = baba * rdoa - baoa * bard;
  const c = baba * oaoa - baoa * baoa - r * r * baba;
  const h = b * b - a * c;
  if (h >= 0 && Math.abs(a) > 1e-12) {
    const t = (-b - Math.sqrt(h)) / a;
    const y = baoa + t * bard;
    if (y > 0 && y < baba && t >= 0 && t <= maxT) return t;
  }
  const t = Math.min(raySphere(o, d, p0, r, maxT), raySphere(o, d, p1, r, maxT));
  return t === Infinity ? -1 : t;
}

function hitscan(shooter, origin, dir) {
  const maxRange = weaponOf(shooter).range + RANGE_SLACK;
  let bestT = maxRange + 1;
  let best = null;
  const tnow = nowMs();
  for (const p of players.values()) {
    if (p.id === shooter.id || !p.alive) continue;
    if (tnow < p.spawnProtUntil) continue;
    const p0 = [p.x, p.y + HIT_RADIUS, p.z];
    const p1 = [p.x, p.y + PLAYER_HEIGHT - HIT_RADIUS, p.z];
    const t = rayCapsule(origin, dir, p0, p1, HIT_RADIUS, maxRange);
    if (t >= 0 && t < bestT) {
      bestT = t;
      best = p;
    }
  }
  return best;
}

function applyDamage(victim, shooter) {
  victim.hp -= weaponOf(shooter).dmg;
  if (victim.hp > 0) {
    broadcast('hit', { id: victim.id, hp: victim.hp, by: shooter.id });
    return;
  }
  victim.hp = 0;
  victim.alive = false;
  victim.w = 0;
  victim.deaths += 1;
  shooter.kills += 1;
  victim.respawnAt = nowMs() + RESPAWN_MS;
  broadcast('kill', {
    id: victim.id,
    by: shooter.id,
    killerKills: shooter.kills,
    victimDeaths: victim.deaths,
  });
  if (phase === 'live' && shooter.kills >= FRAG_LIMIT) endLive();
}

function onJoin(ws, msg) {
  if (ws.player) return;
  if (players.size >= MAX_PLAYERS) {
    ws.close(1013, 'full');
    return;
  }
  const id = nextId++;
  const p = {
    id,
    ws,
    name: sanitizeName(msg.name),
    color: pickColor(),
    x: 0,
    y: 0,
    z: 0,
    yaw: 0,
    pitch: 0,
    hp: MAX_HP,
    kills: 0,
    deaths: 0,
    wins: 0,
    alive: true,
    w: 0,
    spawnProtUntil: 0,
    ignoreStateUntil: 0,
    respawnAt: 0,
    fireBucket: 0,
    fireAt: 0,
  };
  ws.player = p;
  players.set(id, p);
  const spawn = placeAtSpawn(p);
  send(ws, 'welcome', {
    id,
    spawn,
    players: [...players.values()].map(publicPlayer),
    round: roundPayload(),
    now: nowMs(),
    weaponSpawns: weaponSpawnsPayload(),
    weapons: weaponsAvail(),
  });
  sendRound(ws);
  broadcast('joined', { player: publicPlayer(p) }, ws);
  if (phase === 'warmup' && players.size >= 2) startLive();
}

function onState(p, msg) {
  if (!p.alive) return;
  const t = nowMs();
  if (t < p.ignoreStateUntil) return;
  const { x, y, z, yaw, pitch } = msg;
  if (![x, y, z, yaw, pitch].every(Number.isFinite)) return;
  const dx = x - p.x;
  const dy = y - p.y;
  const dz = z - p.z;
  if (dx * dx + dy * dy + dz * dz > TELEPORT_MAX * TELEPORT_MAX) return;
  p.x = clamp(x, bounds.min[0], bounds.max[0]);
  p.y = clamp(y, bounds.min[1], bounds.max[1]);
  p.z = clamp(z, bounds.min[2], bounds.max[2]);
  p.yaw = yaw;
  p.pitch = pitch;
  tryPickup(p);
}

function onShoot(p, msg) {
  const t = nowMs();
  if (!p.alive) return;
  if (t < p.spawnProtUntil) return;
  if (!allowFire(p, t)) return;
  const o = msg.o;
  const dIn = msg.d;
  if (!Array.isArray(o) || !Array.isArray(dIn) || o.length !== 3 || dIn.length !== 3) return;
  if (![...o, ...dIn].every(Number.isFinite)) return;
  const len = Math.hypot(dIn[0], dIn[1], dIn[2]);
  if (len < 0.5 || len > 1.5) return;
  const d = [dIn[0] / len, dIn[1] / len, dIn[2] / len];
  broadcast('shoot', { id: p.id, o, d, w: p.w });
  const victim = hitscan(p, o, d);
  if (victim) applyDamage(victim, p);
}

wss.on('connection', (ws) => {
  ws.isAlive = true;
  ws.player = null;
  ws.on('error', (err) => {
    console.warn('[ws] socket error:', err.message);
  });
  ws.on('pong', () => {
    ws.isAlive = true;
  });
  ws.on('message', (raw) => {
    ws.isAlive = true;
    let msg;
    try {
      msg = JSON.parse(typeof raw === 'string' ? raw : raw.toString());
    } catch {
      return;
    }
    if (!msg || typeof msg.t !== 'string') return;
    if (msg.t === 'join') {
      onJoin(ws, msg);
      return;
    }
    const p = ws.player;
    if (!p) return;
    if (msg.t === 'state') onState(p, msg);
    else if (msg.t === 'shoot') onShoot(p, msg);
    else if (msg.t === 'ping') send(ws, 'pong', { ts: msg.ts });
  });
  ws.on('close', () => {
    const p = ws.player;
    if (!p) return;
    players.delete(p.id);
    ws.player = null;
    broadcast('left', { id: p.id });
    if (players.size < 2 && phase !== 'warmup') startWarmup();
  });
});

setInterval(() => {
  for (const ws of wss.clients) {
    if (ws.isAlive === false) {
      ws.terminate();
      continue;
    }
    ws.isAlive = false;
    ws.ping();
  }
}, HEARTBEAT_MS);

setInterval(() => {
  const t = nowMs();
  for (const p of players.values()) {
    if (p.respawnAt && t >= p.respawnAt) {
      const spawn = placeAtSpawn(p);
      broadcast('respawn', { id: p.id, spawn });
    }
  }
  tickWeaponPads(t);
  if (phase === 'live' && t >= endsAt) endLive();
  else if (phase === 'intermission' && t >= endsAt) finishIntermission();
  broadcast('snapshot', {
    players: [...players.values()].map((p) => ({
      id: p.id,
      x: p.x,
      y: p.y,
      z: p.z,
      yaw: p.yaw,
      pitch: p.pitch,
      hp: p.hp,
      alive: p.alive,
      w: p.w,
    })),
    now: t,
  });
}, TICK_MS);

const PORT = Number(process.env.PORT) || 3000;
server.listen(PORT, '0.0.0.0', () => {
  console.log(`queake-arena listening on :${PORT}`);
});
