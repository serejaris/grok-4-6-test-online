#!/usr/bin/env node
// Headless two-client duel against a live Queake server.
import { WebSocket } from "ws";

const base = process.argv[2] || "http://127.0.0.1:3000";
const url = new URL(base);
const wsUrl = `${url.protocol === "https:" ? "wss:" : "ws:"}//${url.host}/ws`;
const timeoutMs = Number(process.env.DUEL_TIMEOUT_MS || 25000);

function connect(name) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(wsUrl);
    const inbox = [];
    const waiters = [];
    ws.on("message", (raw) => {
      const msg = JSON.parse(String(raw));
      inbox.push(msg);
      for (let i = waiters.length - 1; i >= 0; i--) {
        if (waiters[i].pred(msg)) {
          waiters[i].ok(msg);
          waiters.splice(i, 1);
        }
      }
    });
    ws.on("error", reject);
    ws.on("open", () => {
      ws.send(JSON.stringify({ t: "join", name }));
      resolve({
        ws,
        inbox,
        send(msg) {
          ws.send(JSON.stringify(msg));
        },
        wait(pred, ms = 8000) {
          const hit = inbox.find(pred);
          if (hit) return Promise.resolve(hit);
          return new Promise((ok, err) => {
            const timer = setTimeout(() => err(new Error(`${name} timed out waiting`)), ms);
            waiters.push({
              pred,
              ok(msg) {
                clearTimeout(timer);
                ok(msg);
              },
            });
          });
        },
      });
    });
  });
}

async function walk(client, from, to) {
  const dist = Math.hypot(to[0] - from[0], to[1] - from[1], to[2] - from[2]);
  const steps = Math.max(1, Math.ceil(dist / 7.5));
  for (let i = 1; i <= steps; i++) {
    const t = i / steps;
    client.send({
      t: "state",
      x: from[0] + (to[0] - from[0]) * t,
      y: from[1] + (to[1] - from[1]) * t,
      z: from[2] + (to[2] - from[2]) * t,
      yaw: to[3] || 0,
      pitch: 0,
    });
    await new Promise((r) => setTimeout(r, 20));
  }
}

const deadline = setTimeout(() => {
  console.error("duel timeout");
  process.exit(1);
}, timeoutMs);

try {
  const healthRes = await fetch(`${url.origin}/healthz`);
  const health = await healthRes.json();
  if (!health.ok) throw new Error(`healthz not ok: ${JSON.stringify(health)}`);

  const a = await connect("Alpha");
  const welcomeA = await a.wait((m) => m.t === "welcome");
  const b = await connect("Bravo");
  const welcomeB = await b.wait((m) => m.t === "welcome");
  await a.wait((m) => m.t === "joined" && m.player && m.player.id === welcomeB.id);

  const posA = welcomeA.spawn;
  const posB = welcomeB.spawn;
  a.send({ t: "state", x: posA[0], y: posA[1], z: posA[2], yaw: posA[3] || 0, pitch: 0 });
  b.send({ t: "state", x: posB[0], y: posB[1], z: posB[2], yaw: posB[3] || 0, pitch: 0 });

  const seenB = await a.wait(
    (m) => m.t === "snapshot" && Array.isArray(m.players) && m.players.some((p) => p.id === welcomeB.id),
    4000,
  );
  const seenA = await b.wait(
    (m) => m.t === "snapshot" && Array.isArray(m.players) && m.players.some((p) => p.id === welcomeA.id),
    4000,
  );

  await new Promise((r) => setTimeout(r, 350));
  await walk(a, posA, [0, 0.1, 0, Math.PI]);
  await walk(b, posB, [0, 0.1, -4, 0]);
  await new Promise((r) => setTimeout(r, 1600));
  a.send({ t: "shoot", o: [0, 0.1 + 1.52, 0], d: [0, 0, -1] });

  const hit = await Promise.race([
    a.wait((m) => m.t === "hit" || m.t === "kill", 4000),
    b.wait((m) => m.t === "hit" || m.t === "kill", 4000),
  ]);

  const round = [...a.inbox, ...b.inbox].reverse().find((m) => m.t === "round");

  const lastSnap = [...a.inbox].reverse().find((m) => m.t === "snapshot");
  const me = lastSnap && Array.isArray(lastSnap.players)
    ? lastSnap.players.find((p) => p.id === welcomeA.id)
    : null;
  const from = me ? [me.x, me.y, me.z, me.yaw || 0] : posA;
  const pads = welcomeA.weaponSpawns;
  if (!Array.isArray(pads) || !pads[0]) throw new Error("welcome missing weaponSpawns[0]");
  const pad = pads[0];
  await new Promise((r) => setTimeout(r, 350));
  await walk(a, from, [pad.x, pad.y, pad.z, 0]);
  const pickup = await a.wait((m) => m.t === "weapon", 4000);


  a.ws.close();
  b.ws.close();
  clearTimeout(deadline);

  console.log(JSON.stringify({
    ok: true,
    url: url.origin,
    health,
    ids: [welcomeA.id, welcomeB.id],
    snapshotSeesPeer: Boolean(seenA && seenB),
    combat: hit.t,
    pickup: { i: pickup.i, id: pickup.id, w: pickup.w },
    phase: (round && round.phase) || health.phase,
  }));
} catch (err) {
  clearTimeout(deadline);
  console.error(String(err && err.stack || err));
  process.exit(1);
}
