# Queake Arena protocol

Shared contract for server.js and public/js. Room is always `arena`.

## HTTP
- `GET /` → `public/index.html`
- `GET /healthz` → `200 {"ok":true,"players":N,"phase":"warmup"|"live"|"intermission"}`
- `GET /arena.json` → shared map
- `ws://host/ws` upgrade

## Constants
```
TICK_MS=50
MAX_HP=100
RESPAWN_MS=2000
SPAWN_PROT_MS=1500
ROUND_MS=120000
INTERMISSION_MS=8000
FRAG_LIMIT=10
MAX_PLAYERS=16
FIRE_MS=180
DAMAGE=28
RANGE=78
HIT_RADIUS=0.55
PLAYER_HEIGHT=1.72
EYE=1.52
```

## Client → server
| t | payload |
|---|---|
| join | `{ name }` name ≤16 chars |
| state | `{ x,y,z,yaw,pitch }` 30–60 Hz while alive |
| shoot | `{ o:[x,y,z], d:[x,y,z] }` unit dir, origin at eye |
| ping | `{ ts }` |

## Server → client
| t | payload |
|---|---|
| welcome | `{ id, spawn:[x,y,z,yaw], players:[Player], round:Round, now }` |
| joined | `{ player: Player }` |
| left | `{ id }` |
| snapshot | `{ players:[{id,x,y,z,yaw,pitch,hp,alive}], now }` 20 Hz, positions only |
| shoot | `{ id, o, d }` tracer relay |
| hit | `{ id, hp, by }` |
| kill | `{ id, by, killerKills, victimDeaths }` |
| respawn | `{ id, spawn:[x,y,z,yaw] }` |
| round | `{ phase, endsAt, scores:{round, wins:[{id,name,wins,kills,deaths}]}, leader }` |
| pong | `{ ts }` |

## Player
```
{ id, name, color, x, y, z, yaw, pitch, hp, kills, deaths, wins, alive }
```
`color` is hex string assigned by server from a fixed palette.

## Round
- `warmup` until ≥2 connected players, then auto-start `live`.
- `live` ends at `endsAt` (now+120s) or when any player reaches 10 kills this round.
- Winner is highest kills this round (tie → first to that score / lower id).
- Then `intermission` 8s, increment winner.wins, reset hp/kills/deaths/positions, `round`++ , back to `live` if ≥2 else `warmup`.

## Combat
Server does NOT trust client hits. On `shoot`:
1. Reject if dead, spawn-prot, fire-rate leaky bucket, bad vectors.
2. Broadcast `shoot` for tracers.
3. Ray vs other alive players: capsule at (x,y,z) radius 0.55 height 1.72.
4. Closest hit within RANGE takes DAMAGE. Armor none.
5. hp>0 → `hit`. hp≤0 → `kill` then after 2s `respawn` at farthest spawn from enemies.

## Movement
Client predicts locally using `arena.json` boxes as AABB colliders.
Server clamps incoming state to bounds and rejects NaN / huge teleports (>8u from last accepted).
After server teleport (`respawn`) ignore client state for 300ms.

## Client UX
- Pointer lock FPS, WASD, Space jump, Shift walk, LMB shoot, Tab scoreboard, R ready overlay hide.
- Low-poly Three.js: flat Lambert boxes from arena.json, colored capsule remotes, rail tracers.
- HUD: crosshair, HP, timer/phase, killfeed, scoreboard, round banner.
- Auto-join after nick (default random `fragNN`). Same origin `/ws`.
- Interpolate remotes ~80ms in the past.
