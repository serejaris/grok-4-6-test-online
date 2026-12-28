# Queake Arena protocol

Shared contract for server.js and public/js. Room is always `arena`.

## HTTP
- `GET /` → `public/index.html`
- `GET /healthz` → `200 {"ok":true,"players":N,"phase":"warmup"|"live"|"intermission"}`
- `GET /arena.json` → shared map (bounds, player, spawns, pads, boxes, weaponSpawns)
- `GET /sfx/*.mp3` → ElevenLabs-generated SFX
- `ws://host/ws` upgrade

## Weapons (authoritative table — copy into server.js)
```
id  name  dmg  fireMs  range  role
0   MG    12   90      48     spawn default, never a floor pickup
1   SG    64   750     16     close boom
2   LG    18   55      26     shaft
3   RG    80   1400    90     hitscan rail
```
Death resets `w` to `0`. Pickup replaces current weapon. Server ignores any client-sent weapon id.

## Map (`public/arena.json`)
Required fields:
```
bounds: { min:[x,y,z], max:[x,y,z] }
player: { radius, height, eye, speed, sprint, jump, gravity }
spawns: [[x,y,z,yaw], ...]   ≥8
pads:   [{ x, z, impulse:[0,n,0] }, ...]
boxes:  [{ min:[x,y,z], max:[x,y,z], color:"#rrggbb" }, ...]
weaponSpawns: [{ x, z, y, w }, ...]   w is 1|2|3 only
```
Upgrade vs v1: larger readable Q3 yard — mid tower, two high perches, side bunkers, ramps (stepped AABBs), colored trim, ≥6 weapon pads, ≥4 jump pads. Keep collision as AABB boxes only. Bounds roughly ±36, max Y ≥16.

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
HIT_RADIUS=0.55
PLAYER_HEIGHT=1.72
EYE=1.52
WEAPON_RESPAWN_MS=18000
RANGE_SLACK=4
```

## Client → server
| t | payload |
|---|---|
| join | `{ name }` name ≤16 chars |
| state | `{ x,y,z,yaw,pitch }` 30–60 Hz while alive |
| shoot | `{ o:[x,y,z], d:[x,y,z] }` unit dir, origin at eye. NO weapon id. |
| ping | `{ ts }` |

## Server → client
| t | payload |
|---|---|
| welcome | `{ id, spawn:[x,y,z,yaw], players:[Player], round:Round, now, weaponSpawns:[{x,z,y,w}], weapons:[0|1] }` |
| joined | `{ player: Player }` |
| left | `{ id }` |
| snapshot | `{ players:[{id,x,y,z,yaw,pitch,hp,alive,w}], now }` 20 Hz |
| shoot | `{ id, o, d, w }` tracer relay, `w` is server weapon |
| hit | `{ id, hp, by }` |
| kill | `{ id, by, killerKills, victimDeaths }` |
| respawn | `{ id, spawn:[x,y,z,yaw] }` target `w` is 0 |
| weapon | `{ i, id, w }` pickup index `i` taken by player `id`, now holding `w`; that pad is down |
| weaponup | `{ i }` pad `i` is available again |
| round | `{ phase, endsAt, scores:{round, wins:[{id,name,wins,kills,deaths}]}, leader }` |
| pong | `{ ts }` |

## Player
```
{ id, name, color, x, y, z, yaw, pitch, hp, kills, deaths, wins, alive, w }
```

## Round
Unchanged: warmup until ≥2; live 120s or first to 10; intermission 8s; increment winner.wins; reset hp/kills/deaths/w/positions; next live or warmup. Drop below 2 → warmup.

## Combat
Server does NOT trust client hits. On `shoot`:
1. Reject if dead, spawn-prot, fire-rate leaky bucket using **current weapon fireMs**, bad vectors.
2. Broadcast `shoot` with server `w`.
3. Ray vs other alive players: capsule at (x,y,z) radius 0.55 height 1.72.
4. Closest hit within `weapon.range + RANGE_SLACK` takes `weapon.dmg`.
5. hp>0 → `hit`. hp≤0 → `kill`, victim.w=0, after 2s `respawn` at farthest spawn.

On `state`, if player is within 1.6 xz of an up weapon pad, grant that `w`, start `WEAPON_RESPAWN_MS` cooldown, broadcast `weapon`. When cooldown ends, broadcast `weaponup`.

Teleport clamp >8u still applies. After respawn ignore client state 300ms.

## Client UX
- Pointer lock FPS, WASD, Space jump, Shift walk, LMB shoot, Tab scoreboard.
- Distinct low-poly first-person meshes per weapon + world pickup meshes + better player (torso/head/legs/held gun), not a single capsule+box rail.
- HUD: crosshair, HP, **weapon name + fire hint**, timer/phase, killfeed, scoreboard, round banner.
- Play `/sfx/<file>.mp3` on events (see SFX table). Mute with `M`.
- Interpolate remotes ~80ms in the past.

## SFX files (`public/sfx/`)
| file | event |
|---|---|
| mg.mp3 | fire w=0 |
| sg.mp3 | fire w=1 |
| lg.mp3 | fire w=2 |
| rg.mp3 | fire w=3 |
| hit.mp3 | local player dealt a hit |
| hurt.mp3 | local player took damage |
| death.mp3 | any kill |
| pickup.mp3 | local player took a weapon |
| jump.mp3 | local jump |
| pad.mp3 | local jump pad |
| fight.mp3 | round → live |
| roundover.mp3 | round → intermission |
