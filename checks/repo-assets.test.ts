import { describe, test, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (rel: string) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
const exists = (rel: string) => fs.existsSync(path.join(ROOT, rel));

function readPngSize(buffer: Buffer) {
  expect(buffer.toString('ascii', 1, 4)).toBe('PNG');
  return { width: buffer.readUInt32BE(16), height: buffer.readUInt32BE(20) };
}

function walkFiles(dir: string, out: string[] = []): string[] {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (['node_modules', '.output', '.wxt', '.git', 'dist'].includes(entry.name)) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walkFiles(full, out);
    else out.push(full);
  }
  return out;
}

describe('Chromium MV3 configuration & repository hygiene', () => {
  test('package.json, wxt.config.ts, and CI target Chromium MV3 cleanly without Firefox or tabs permission', () => {
    const pkg = JSON.parse(read('package.json'));
    expect(pkg.license).toBe('MIT');
    expect(pkg.scripts['dev:firefox']).toBeUndefined();
    expect(pkg.scripts['build:firefox']).toBeUndefined();
    expect(pkg.scripts['zip:firefox']).toBeUndefined();
    expect(pkg.scripts.build).toContain('wxt build');

    const wxtCfg = read('wxt.config.ts');
    expect(wxtCfg).toContain('manifestVersion: 3');
    expect(wxtCfg).toContain("minimum_chrome_version: '102'");
    expect(wxtCfg).toContain("permissions: ['storage', 'scripting']");
    expect(wxtCfg).not.toContain("'tabs'");
    expect(wxtCfg).not.toMatch(/firefox|gecko/i);

    const ci = read('.github/workflows/ci.yml');
    expect(ci).toContain('npm run build');
    expect(ci).not.toMatch(/firefox/i);
    expect(exists('LICENSE')).toBe(true);
  });

  test('public/icons is the single icon source of truth with valid PNG sizes (no duplicated root icons/)', () => {
    expect(exists('icons')).toBe(false);
    for (const state of ['enabled', 'disabled']) {
      expect(exists(`public/icons/svg/toc-${state}.svg`)).toBe(true);
      for (const size of [16, 32, 48, 128]) {
        const buf = fs.readFileSync(path.join(ROOT, `public/icons/png/toc-${state}-${size}.png`));
        expect(readPngSize(buf)).toEqual({ width: size, height: size });
      }
    }
  });

  test('en and zh_CN locales have matching keys, valid placeholders, and zero unused keys', () => {
    const en = JSON.parse(read('public/_locales/en/messages.json'));
    const zh = JSON.parse(read('public/_locales/zh_CN/messages.json'));
    const enKeys = Object.keys(en).sort();
    const zhKeys = Object.keys(zh).sort();
    expect(enKeys.length).toBeGreaterThan(0);
    expect(enKeys).toEqual(zhKeys);

    // Every $PLACEHOLDER$ in message text must have a matching entry in placeholders
    for (const [locale, data] of [['en', en], ['zh_CN', zh]] as const) {
      for (const [key, entry] of Object.entries<any>(data)) {
        const used = [...String(entry.message || '').matchAll(/\$([A-Za-z0-9_]+)\$/g)].map((m) => (m[1] ?? '').toLowerCase());
        const declared = Object.keys(entry.placeholders || {}).map((k) => k.toLowerCase());
        for (const ph of used) {
          expect(declared, `${locale}.${key} missing placeholder ${ph}`).toContain(ph);
        }
      }
    }

    // Zero unused keys against src/ + entrypoints/ + wxt.config.ts
    const codeFiles = walkFiles(ROOT).filter((f) => {
      const rel = path.relative(ROOT, f).replace(/\\/g, '/');
      return /\.(ts|html)$/.test(rel) && (rel.startsWith('src/') || rel.startsWith('entrypoints/') || rel === 'wxt.config.ts');
    });
    const codeBlob = codeFiles.map((f) => fs.readFileSync(f, 'utf8')).join('\n');
    const unused = enKeys.filter((k) => !codeBlob.includes(k));
    expect(unused).toEqual([]);
  });
});
