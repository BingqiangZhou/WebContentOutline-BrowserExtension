// Declarative chatbot adapter registry invariants (src/utils/chatbot-adapters.ts).
// Keeps per-site adapter entries clean, non-overlapping, and valid so adding or
// updating a site remains a pure data edit.

import assert from 'node:assert/strict';
import { test } from 'vitest';
import { loadChatbotAdapters } from './test-helpers.mjs';

const { CHATBOT_ADAPTERS, findChatbotAdapter, hostMatches } = loadChatbotAdapters();

test('every adapter has a unique id, display name, host list and non-empty selectors', () => {
  const seenIds = new Set();
  const seenHosts = new Set();
  assert.ok(CHATBOT_ADAPTERS.length >= 10, 'covers major AI chat platforms');

  for (const adapter of CHATBOT_ADAPTERS) {
    assert.ok(adapter.id && typeof adapter.id === 'string');
    assert.ok(!seenIds.has(adapter.id), `duplicate adapter id: ${adapter.id}`);
    seenIds.add(adapter.id);

    assert.ok(adapter.name && typeof adapter.name === 'string', `${adapter.id} has a display name`);
    assert.ok(Array.isArray(adapter.hosts) && adapter.hosts.length >= 1, `${adapter.id} lists at least one host`);
    for (const h of adapter.hosts) {
      assert.ok(h && !h.includes('/') && !h.startsWith('.'), `${adapter.id} host is a bare hostname: ${h}`);
      assert.ok(!seenHosts.has(h), `duplicate host across adapters: ${h}`);
      seenHosts.add(h);
    }

    assert.ok(adapter.userSelector && adapter.userSelector.trim(), `${adapter.id} userSelector`);
    assert.ok(adapter.assistantSelector && adapter.assistantSelector.trim(), `${adapter.id} assistantSelector`);
    assert.ok(adapter.sentinelSelector && adapter.sentinelSelector.trim(), `${adapter.id} sentinelSelector`);

    if (adapter.origins) {
      for (const origin of adapter.origins) {
        const parsed = new URL(origin);
        assert.equal(origin, parsed.origin, `${adapter.id} origin has no trailing slash or path: ${origin}`);
        assert.ok(
          adapter.hosts.some((h) => hostMatches(parsed.hostname, h)),
          `${adapter.id} origin ${origin} matches one of its own hosts`
        );
      }
    }
  }
});

test('hostMatches handles exact host and subdomains without suffix spoofing', () => {
  assert.equal(hostMatches('chatgpt.com', 'chatgpt.com'), true);
  assert.equal(hostMatches('www.chatgpt.com', 'chatgpt.com'), true);
  assert.equal(hostMatches('evilchatgpt.com', 'chatgpt.com'), false);
  assert.equal(hostMatches('chatgpt.com.evil.org', 'chatgpt.com'), false);
});

test('findChatbotAdapter resolves known hosts and returns null for unrelated sites', () => {
  assert.equal(findChatbotAdapter('chatgpt.com')?.id, 'chatgpt');
  assert.equal(findChatbotAdapter('sub.claude.ai')?.id, 'claude');
  assert.equal(findChatbotAdapter('www.kimi.com')?.id, 'kimi');
  assert.equal(findChatbotAdapter('example.com'), null);
});
