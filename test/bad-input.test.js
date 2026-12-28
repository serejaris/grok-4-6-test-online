const { test } = require('node:test');
const assert = require('node:assert');
const net = require('net');
const path = require('path');
const { spawn } = require('child_process');
const WebSocket = require('ws');

const PORT = 3000 + Math.floor(Math.random() * 1000) + 100;

function start() {
  const server = spawn(process.execPath, [path.join(__dirname, '..', 'server.js')], { env: { ...process.env, PORT: String(PORT) } });
  server.stderr.resume();
  return new Promise((resolve) => server.stdout.once('data', () => resolve(server)));
}

const pause = () => new Promise((resolve) => setTimeout(resolve, 500));

function join(name) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(`ws://127.0.0.1:${PORT}/ws`);
    ws.on('open', () => ws.send(JSON.stringify({ t: 'join', name })));
    ws.on('message', (raw) => { if (JSON.parse(raw).t === 'welcome') resolve(ws); });
    ws.on('error', reject);
  });
}

function sendInvalidFrame() {
  return new Promise((resolve) => {
    const socket = net.connect(PORT, '127.0.0.1', () => {
      socket.write('GET /ws HTTP/1.1\r\nHost: x\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\nSec-WebSocket-Version: 13\r\n\r\n');
    });
    socket.once('data', () => {
      socket.write(Buffer.from([0xf1, 0x80, 0, 0, 0, 0]));
      setTimeout(() => { socket.destroy(); resolve(); }, 300);
    });
    socket.on('error', () => resolve());
  });
}

async function survives(attack) {
  const server = await start();
  try {
    const player = await join('steady');
    await attack();
    await pause();
    assert.strictEqual(server.exitCode, null);
    assert.strictEqual(player.readyState, WebSocket.OPEN);
    player.close();
  } finally {
    server.kill('SIGKILL');
  }
}

test('an invalid websocket frame does not stop the server', () => survives(sendInvalidFrame));

test('a join with an object for a name does not stop the server', () => survives(async () => {
  const ws = await join({ toString: 1, valueOf: 1 });
  ws.close();
}));
