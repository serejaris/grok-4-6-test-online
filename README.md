# QUEAKE 3 ARENA

Low-poly first-person arena shooter for a live stream. One public URL, one shared room, several deathmatch rounds.

**Play now:** https://queake-arena-production.up.railway.app/

Plan: [issue #1](https://github.com/serejaris/grok-4-6-test-online/issues/1)

## Play

```bash
npm install
npm start
```

Open the Railway URL twice, or http://localhost:3000 locally. Click the canvas to lock the mouse.

| | |
|---|---|
| WASD | move |
| Mouse | look |
| LMB | shoot |
| Space | jump |
| Shift | walk |
| Tab | scoreboard |

Rounds last 120 seconds or first to 10 frags. Intermission, then the next round.

## Stack

Node + Express + `ws`, Three.js from CDN, Railway (`PORT`, `npm start`).
