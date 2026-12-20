// Unit tests for src/utils/chat-signals.ts (lightweight chat UI detection &
// streaming debounce signals with optional scopeSelector text growth tracking).

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import { test } from 'vitest';
import { stripTsSyntax, stripImportsAndExports } from './test-helpers.mjs';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function loadChatSignals(docMock, nowFn) {
  const file = path.join(repoRoot, 'src/utils/chat-signals.ts');
  const source = stripImportsAndExports(stripTsSyntax(fs.readFileSync(file, 'utf8')));
  const sandbox = {
    console,
    Date: nowFn ? { now: nowFn } : Date,
    document: docMock || {
      querySelector() { return null; },
      querySelectorAll() { return []; }
    },
    __exports: {}
  };
  sandbox.globalThis = sandbox;
  vm.runInNewContext(
    source + '\n' +
    '__exports.hasChatUiSignals = hasChatUiSignals;\n' +
    '__exports.isStreaming = isStreaming;\n' +
    '__exports.resetStreamingState = resetStreamingState;',
    sandbox,
    { filename: file }
  );
  return sandbox.__exports;
}

test('hasChatUiSignals detects role="log"/"feed" and composer textarea + send button without site hardcoding', () => {
  const ariaMod = loadChatSignals({
    querySelector(sel) { return sel.includes('role="log"') ? {} : null; },
    querySelectorAll() { return []; }
  });
  assert.equal(ariaMod.hasChatUiSignals(), true);

  const composerMod = loadChatSignals({
    querySelector(sel) {
      if (sel.includes('textarea')) return {};
      if (sel.includes('button[type="submit"]')) return {};
      return null;
    },
    querySelectorAll() { return []; }
  });
  assert.equal(composerMod.hasChatUiSignals(), true);

  const articleMod = loadChatSignals({
    querySelector() { return null; },
    querySelectorAll() { return []; }
  });
  assert.equal(articleMod.hasChatUiSignals(), false);
});

test('isStreaming detects stop button and scopeSelector text growth across TTL windows', () => {
  let clock = 1000;
  const stopBtn = { offsetParent: {} };
  const stopMod = loadChatSignals({
    querySelector(sel) { return sel.includes('Stop') ? stopBtn : null; },
    querySelectorAll() { return []; }
  }, () => clock);
  assert.equal(stopMod.isStreaming({ hasCustomChat: true }), true);
  assert.equal(stopMod.isStreaming(), true, 'cached within TTL');
  stopMod.resetStreamingState();
  assert.equal(stopMod.isStreaming(), false, 'no streaming when neither custom chat nor scopeSelector is active');

  let scopeClock = 1000;
  const scopeEl = { textContent: 'Short start' };
  const growMod = loadChatSignals({
    querySelector(sel) { return sel === '.chat-scope' ? scopeEl : null; },
    querySelectorAll() { return []; }
  }, () => scopeClock);

  // First read establishes baseline length
  assert.equal(growMod.isStreaming({ scopeSelector: '.chat-scope', hasCustomChat: true }), false);
  // Grow text by > 20 chars after TTL expires -> streaming = true
  scopeEl.textContent = 'Short start plus a lot of newly streamed markdown content from the model';
  scopeClock += 500;
  assert.equal(growMod.isStreaming({ scopeSelector: '.chat-scope', hasCustomChat: true }), true);
  // Stop growing after another TTL -> streaming = false
  scopeClock += 500;
  assert.equal(growMod.isStreaming({ scopeSelector: '.chat-scope', hasCustomChat: true }), false);
});
