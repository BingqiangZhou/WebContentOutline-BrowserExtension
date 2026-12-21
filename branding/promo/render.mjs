// 网页目录助手 · 宣传片渲染脚本
// 用法：
//   node render.mjs [--lang zh|en]        → 渲染完整 1080p MP4（含配音 + 合成音轨）
//   node render.mjs --frames 3,8.5,16.6   → 只导出指定时间点的预览 PNG（preview-<lang>/ 目录）
// 配音素材：voice/<lang>/01.wav … 06.wav（6 段旁白），缺文件时自动退回无声版本。
import { chromium } from 'playwright-core';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const dir = path.dirname(fileURLToPath(import.meta.url));
const arg = (name, dflt) => {
  const i = process.argv.indexOf(name);
  return i > -1 && process.argv[i + 1] ? process.argv[i + 1] : dflt;
};
const lang = arg('--lang', 'zh') === 'en' ? 'en' : 'zh';
const stageUrl = pathToFileURL(path.join(dir, 'stage.html')).href + `?lang=${lang}`;
const outFile = path.join(dir, `web-toc-assistant-promo-1080p${lang === 'en' ? '-en' : ''}.mp4`);
const wavFile = path.join(dir, `promo-audio-${lang}.wav`);
const framesArg = process.argv.indexOf('--frames');
const previewTimes = framesArg > -1 ? process.argv[framesArg + 1].split(',').map(Number) : null;

// 旁白起点与可用窗口（秒）
const VOICE_START = [0.45, 5.85, 11.55, 19.75, 26.7, 33.5];
const VOICE_END = [5.4, 11.0, 19.3, 26.3, 32.9, null]; // null = 直到片尾

/* ---------------- WAV 读写 ---------------- */
function readWav(file) {
  const buf = fs.readFileSync(file);
  let off = 12;
  let fmt = null;
  let data = null;
  while (off + 8 <= buf.length) {
    const id = buf.toString('ascii', off, off + 4);
    const size = buf.readUInt32LE(off + 4);
    if (id === 'fmt ') fmt = { ch: buf.readUInt16LE(off + 10), sr: buf.readUInt32LE(off + 12), bits: buf.readUInt16LE(off + 22) };
    else if (id === 'data') data = { start: off + 8, size: Math.min(size, buf.length - off - 8) };
    off += 8 + size + (size % 2);
  }
  if (!fmt || !data) throw new Error('无法解析 WAV: ' + file);
  const bytes = fmt.bits / 8;
  const n = Math.floor(data.size / (fmt.ch * bytes));
  const out = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    let s = 0;
    for (let c = 0; c < fmt.ch; c++) {
      const p = data.start + (i * fmt.ch + c) * bytes;
      s += bytes === 2 ? buf.readInt16LE(p) / 32768 : buf.readFloatLE(p);
    }
    out[i] = s / fmt.ch;
  }
  return { samples: out, sr: fmt.sr };
}

function writeWav(file, L, R, SR) {
  const N = L.length;
  const buf = Buffer.alloc(44 + N * 4);
  buf.write('RIFF', 0);
  buf.writeUInt32LE(36 + N * 4, 4);
  buf.write('WAVEfmt ', 8);
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20);
  buf.writeUInt16LE(2, 22);
  buf.writeUInt32LE(SR, 24);
  buf.writeUInt32LE(SR * 4, 28);
  buf.writeUInt16LE(4, 32);
  buf.writeUInt16LE(16, 34);
  buf.write('data', 36);
  buf.writeUInt32LE(N * 4, 40);
  for (let i = 0; i < N; i++) {
    buf.writeInt16LE(Math.round(Math.max(-1, Math.min(1, L[i])) * 32767), 44 + i * 4);
    buf.writeInt16LE(Math.round(Math.max(-1, Math.min(1, R[i])) * 32767), 46 + i * 4);
  }
  fs.writeFileSync(file, buf);
}

/* ---------------- 合成音轨：旁白 + 氛围垫底 + 点击 + 转场 ---------------- */
function buildAudio(file, tl) {
  const SR = 48000;
  const N = Math.ceil(tl.duration * SR);
  const L = new Float32Array(N);
  const R = new Float32Array(N);

  let seed = 20261221;
  const rnd = () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed / 4294967296;
  };

  // ---- 旁白 ----
  const voiceDir = path.join(dir, 'voice', lang);
  let voiceCount = 0;
  for (let i = 0; i < VOICE_START.length; i++) {
    const src = path.join(voiceDir, String(i + 1).padStart(2, '0') + '.wav');
    if (!fs.existsSync(src)) continue;
    const start = VOICE_START[i];
    const end = VOICE_END[i] == null ? tl.duration - 0.2 : VOICE_END[i];
    const window = end - start;
    let use = src;
    let clip = readWav(src);
    if (clip.samples.length / clip.sr > window) {
      const tempo = Math.min(1.15, clip.samples.length / clip.sr / (window - 0.05));
      const fitted = path.join(voiceDir, String(i + 1).padStart(2, '0') + '_fit.wav');
      const r = spawnSync('ffmpeg', ['-y', '-loglevel', 'error', '-i', src, '-af', `atempo=${tempo.toFixed(4)}`, '-ar', String(SR), '-ac', '2', fitted]);
      if (r.status === 0) {
        use = fitted;
        clip = readWav(fitted);
        console.log(`voice ${i + 1}: 超出窗口，atempo=${tempo.toFixed(3)}`);
      }
    }
    const ratio = clip.sr / SR;
    const len = Math.floor(clip.samples.length / ratio);
    let peak = 0;
    for (let k = 0; k < len; k++) peak = Math.max(peak, Math.abs(clip.samples[Math.floor(k * ratio)]));
    const g = peak > 0 ? 0.72 / peak : 1;
    const off = Math.floor(start * SR);
    const fade = Math.floor(0.008 * SR);
    for (let k = 0; k < len && off + k < N; k++) {
      const s = clip.samples[Math.floor(k * ratio)] * g * Math.min(1, k / fade, (len - k) / fade);
      L[off + k] += s;
      R[off + k] += s;
    }
    voiceCount++;
  }
  const bedGain = voiceCount ? 0.42 : 1;

  // ---- 垫底和弦（Asus4，缓慢起伏） ----
  const tones = [220, 293.66, 329.63, 440];
  const gains = [0.5, 0.34, 0.3, 0.2];
  for (let i = 0; i < N; i++) {
    const t = i / SR;
    const env = Math.min(1, t / 1.8) * Math.min(1, Math.max(0, (tl.duration - t) / 2.2));
    let sl = 0;
    let sr = 0;
    for (let k = 0; k < tones.length; k++) {
      const lfo = 0.72 + 0.28 * Math.sin(2 * Math.PI * (0.06 + 0.021 * k) * t + k * 1.3);
      const f = tones[k];
      sl += gains[k] * lfo * Math.sin(2 * Math.PI * f * 0.9985 * t);
      sr += gains[k] * lfo * Math.sin(2 * Math.PI * f * 1.0015 * t);
    }
    L[i] += sl * 0.03 * env * bedGain;
    R[i] += sr * 0.03 * env * bedGain;
  }

  const addTone = (t0, f0, f1, dur, g) => {
    const start = Math.floor(t0 * SR);
    const len = Math.floor(dur * SR);
    let phase = 0;
    for (let i = 0; i < len && start + i < N; i++) {
      const x = i / SR;
      const f = f0 + (f1 - f0) * (i / len);
      phase += (2 * Math.PI * f) / SR;
      const env = Math.exp(-x / (dur * 0.22)) * Math.min(1, i / 60);
      const s = g * env * Math.sin(phase) * bedGain;
      L[start + i] += s;
      R[start + i] += s;
    }
  };

  const addWhoosh = (t0, dur, g) => {
    const start = Math.floor(t0 * SR);
    const len = Math.floor(dur * SR);
    let lp1 = 0;
    let lp2 = 0;
    for (let i = 0; i < len && start + i < N; i++) {
      const x = i / SR;
      const env = Math.pow(Math.sin((Math.PI * x) / dur), 2);
      const n = rnd() * 2 - 1;
      lp1 += 0.16 * (n - lp1);
      lp2 += 0.02 * (n - lp2);
      const s = g * env * (lp1 - lp2) * bedGain;
      L[start + i] += s * 0.9;
      R[start + i] += s * 1.05;
    }
  };

  for (const c of tl.clicks) {
    addTone(c, 900, 900, 0.09, 0.085);
    addTone(c, 1800, 1800, 0.05, 0.03);
    addTone(c, 170, 150, 0.09, 0.07);
  }
  for (const p of tl.pops) addTone(p, 420, 780, 0.16, 0.05);
  for (const w of tl.whooshes) addWhoosh(w - 0.15, 0.7, 0.035);
  if (tl.chime) {
    addTone(tl.chime, 440, 440, 1.1, 0.05);
    addTone(tl.chime + 0.13, 659.25, 659.25, 1.1, 0.045);
  }

  let peak = 0;
  for (let i = 0; i < N; i++) peak = Math.max(peak, Math.abs(L[i]), Math.abs(R[i]));
  const norm = 0.89 / (peak || 1);
  for (let i = 0; i < N; i++) {
    L[i] *= norm;
    R[i] *= norm;
  }
  writeWav(file, L, R, SR);
  return { peak, norm, voiceCount };
}

/* ---------------- 渲染 ---------------- */
const browser = await chromium.launch({ channel: 'chrome', headless: true });
const page = await browser.newPage({ viewport: { width: 1920, height: 1080 }, deviceScaleFactor: 1 });
page.on('pageerror', (e) => console.error('[pageerror]', e.message));
page.on('console', (m) => {
  if (m.type() === 'error') console.error('[console]', m.text());
});
await page.goto(stageUrl);
await page.waitForFunction('window.__ready === true', null, { timeout: 30000 });
const tl = await page.evaluate('window.__TIMELINE');
console.log('timeline', JSON.stringify(tl));

if (previewTimes) {
  const outDir = path.join(dir, `preview-${lang}`);
  fs.mkdirSync(outDir, { recursive: true });
  for (const t of previewTimes) {
    await page.evaluate((x) => window.__seek(x), t);
    const f = path.join(outDir, `t_${t.toFixed(2).replace('.', '_')}.png`);
    await page.screenshot({ path: f, type: 'png' });
    console.log('preview', f);
  }
  await browser.close();
  process.exit(0);
}

const audio = buildAudio(wavFile, tl);
console.log('audio', wavFile, 'voice clips', audio.voiceCount, 'peak', audio.peak.toFixed(3));

const ff = spawn(
  'ffmpeg',
  [
    '-y', '-loglevel', 'error',
    '-f', 'image2pipe', '-framerate', String(tl.fps), '-c:v', 'png', '-i', '-',
    '-i', wavFile,
    '-c:v', 'libx264', '-preset', 'medium', '-crf', '17', '-pix_fmt', 'yuv420p', '-r', String(tl.fps),
    '-c:a', 'aac', '-b:a', '192k',
    '-shortest', '-movflags', '+faststart',
    outFile,
  ],
  { stdio: ['pipe', 'inherit', 'inherit'] },
);
const ffDone = once(ff, 'close');

const total = Math.round(tl.duration * tl.fps);
const t0 = Date.now();
for (let i = 0; i < total; i++) {
  await page.evaluate((x) => window.__seek(x), i / tl.fps);
  const buf = await page.screenshot({ type: 'png' });
  if (!ff.stdin.write(buf)) await once(ff.stdin, 'drain');
  if (i % 150 === 0 || i === total - 1) {
    console.log(`frame ${i + 1}/${total}  ${((Date.now() - t0) / 1000).toFixed(1)}s`);
  }
}
ff.stdin.end();
await ffDone;
await browser.close();
fs.rmSync(wavFile, { force: true });
console.log('done', outFile);
