// Generates arena SFX through ElevenLabs sound-generation.
// Key source: ELEVENLABS_API_KEY, ~/.config/elevenlabs/key, or macOS keychain.
// The key is never printed.
import { readFileSync, writeFileSync, mkdirSync, renameSync, existsSync, statSync } from 'fs';
import { join, dirname } from 'path';
import { fileURLToPath } from 'url';
import { execFileSync } from 'child_process';
import os from 'os';

const OUT = join(dirname(fileURLToPath(import.meta.url)), '..', 'public', 'sfx');
const API = 'https://api.elevenlabs.io/v1/sound-generation';

const SFX = [
  ['mg.mp3', 'Close dry machinegun burst of 3-4 shots, tight mechanical chatter, no music, no voice', 0.7],
  ['sg.mp3', 'Chunky shotgun boom, close dry blast with a short tail, no music, no voice', 0.9],
  ['lg.mp3', 'Electric lightning shaft zap, crackling energy beam, no music, no voice', 0.6],
  ['rg.mp3', 'Piercing railgun crack followed by a short electric tail, no music, no voice', 1.0],
  ['hit.mp3', 'Short punchy digital hit-marker tick, video game UI shot feedback, dry click', 0.4],
  ['hurt.mp3', 'Dull body impact thud, short fleshy punch, no voice', 0.5],
  ['death.mp3', 'Heavy body collapse on concrete, short weighty fall, no voice', 0.8],
  ['pickup.mp3', 'Bright weapon pickup chime, two ascending notes, video game item collect', 0.6],
  ['jump.mp3', 'Short cloth and boot jump effort, fabric rustle, no voice', 0.4],
  ['pad.mp3', 'Pneumatic jump-pad whoosh, compressed air launch, no voice', 0.7],
  ['fight.mp3', 'Arena horn fight stinger, short brass blast, no speech', 1.2],
  ['roundover.mp3', 'Short end-round buzzer, harsh game horn, no speech', 1.0],
];

function apiKey() {
  const envKey = process.env.ELEVENLABS_API_KEY?.trim();
  if (envKey) return envKey;
  try {
    const fileKey = readFileSync(join(os.homedir(), '.config', 'elevenlabs', 'key'), 'utf8').trim();
    if (fileKey) return fileKey;
  } catch {}
  try {
    const chainKey = execFileSync(
      'security',
      ['find-generic-password', '-s', 'ElevenLabs', '-a', 'scribe', '-w'],
      { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] },
    ).trim();
    if (chainKey) return chainKey;
  } catch {}
  throw new Error('No ElevenLabs API key: set ELEVENLABS_API_KEY, ~/.config/elevenlabs/key, or keychain ElevenLabs/scribe');
}

function headers() {
  return { 'xi-api-key': apiKey(), 'Content-Type': 'application/json' };
}

function kb(bytes) {
  return (bytes / 1024).toFixed(1);
}

async function requestSfx(text, duration) {
  const durationSeconds = Math.max(0.5, duration);
  return fetch(API, {
    method: 'POST',
    headers: headers(),
    body: JSON.stringify({ text, duration_seconds: durationSeconds, prompt_influence: 0.4 }),
  });
}

async function saveMp3(filename, response) {
  if (!response.ok) {
    console.log(`${filename} 0.0 KB fail`);
    return false;
  }
  const buffer = Buffer.from(await response.arrayBuffer());
  if (buffer.length === 0) {
    console.log(`${filename} 0.0 KB fail`);
    return false;
  }
  const temp = join(OUT, `.${filename}.tmp`);
  writeFileSync(temp, buffer);
  renameSync(temp, join(OUT, filename));
  console.log(`${filename} ${kb(buffer.length)} KB ok`);
  return true;
}

async function generateOne(filename, text, duration) {
  let response = await requestSfx(text, duration);
  if (await saveMp3(filename, response)) return true;
  response = await requestSfx(text, duration);
  return saveMp3(filename, response);
}

function allPresent() {
  for (const [filename] of SFX) {
    const path = join(OUT, filename);
    if (!existsSync(path) || statSync(path).size === 0) return false;
  }
  return true;
}

async function main() {
  mkdirSync(OUT, { recursive: true });
  let failed = false;
  for (const [filename, text, duration] of SFX) {
    const path = join(OUT, filename);
    if (existsSync(path) && statSync(path).size > 0) {
      console.log(`${filename} ${kb(statSync(path).size)} KB ok`);
      continue;
    }
    if (!await generateOne(filename, text, duration)) failed = true;
  }
  if (failed || !allPresent()) {
    process.exitCode = 1;
    return;
  }
  process.exitCode = 0;
}

await main();
