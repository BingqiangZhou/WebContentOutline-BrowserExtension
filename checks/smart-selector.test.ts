import { describe, test, expect, beforeEach } from 'vitest';
import { synthesizePickerCandidates, synthesizeScopeCandidates } from '../src/utils/smart-selector.js';
import { escapeCssIdentifier, getStableClasses, cssPathFor, buildPickerSelectors } from '../src/utils/css-selector.js';
import { installDomEnv, FakeElement } from './test-env.js';

describe('css-selector utilities', () => {
  beforeEach(() => {
    installDomEnv('https://example.com/');
  });

  test('escapeCssIdentifier safely escapes Tailwind leading-digit classes', () => {
    const origCss = (globalThis as any).CSS;
    delete (globalThis as any).CSS;
    try {
      expect(escapeCssIdentifier('2xl:flex')).toBe('\\32 xl\\:flex');
      expect(escapeCssIdentifier('-1/2')).toBe('-\\31 \\/2');
    } finally {
      (globalThis as any).CSS = origCss;
    }
  });

  test('getStableClasses filters dynamic state prefixes and CSS-in-JS hashes', () => {
    const el = new FakeElement('div');
    el.className = 'user-prompt hover:bg-blue-500 css-1ab23c title_a1b2c3d4 w-[200px]';
    expect(getStableClasses(el as unknown as Element)).toEqual(['user-prompt']);
  });

  test('buildPickerSelectors produces generalized primary selector and exact fallback', () => {
    const parent = new FakeElement('ul');
    const li1 = new FakeElement('li');
    const li2 = new FakeElement('li');
    parent.append(li1, li2);
    const picked = buildPickerSelectors(li2 as unknown as Element);
    expect(picked.primary).not.toContain(':nth-of-type(2)');
    expect(cssPathFor(li2 as unknown as Element)).toContain(':nth-of-type(2)');
  });
});

describe('smart-selector synthesis', () => {
  let env: ReturnType<typeof installDomEnv>;

  beforeEach(() => {
    env = installDomEnv('https://chat.example.com/');
  });

  test('climbs from clicked leaf <p> to semantic data-* turn container', () => {
    const main = new FakeElement('main', env.doc);
    const turn1 = new FakeElement('div', env.doc);
    turn1.setAttribute('data-message-author-role', 'user');
    const p1 = new FakeElement('p', env.doc);
    p1.textContent = 'First prompt';
    turn1.appendChild(p1);

    const turn2 = new FakeElement('div', env.doc);
    turn2.setAttribute('data-message-author-role', 'user');
    const p2 = new FakeElement('p', env.doc);
    p2.textContent = 'Second prompt';
    turn2.appendChild(p2);

    main.append(turn1, turn2);
    env.doc.body.appendChild(main);

    const cands = synthesizePickerCandidates(p1 as unknown as Element);
    expect(cands.length).toBeGreaterThan(0);
    expect(cands[0]?.selector).toContain('[data-message-author-role="user"]');
    expect(cands[0]?.matchCount).toBe(2);
  });

  test('preserves Tailwind alignment differentiator to separate user vs assistant bubbles', () => {
    const feed = new FakeElement('div', env.doc);
    feed.id = 'messages';
    const user1 = new FakeElement('div', env.doc);
    user1.className = 'animate-message-in flex justify-end';
    user1.textContent = 'Prompt 1';
    const ai1 = new FakeElement('div', env.doc);
    ai1.className = 'animate-message-in flex justify-start';
    ai1.textContent = 'Reply 1';
    const user2 = new FakeElement('div', env.doc);
    user2.className = 'animate-message-in flex justify-end';
    user2.textContent = 'Prompt 2';
    feed.append(user1, ai1, user2);
    env.doc.body.appendChild(feed);

    const cands = synthesizePickerCandidates(user1 as unknown as Element);
    expect(cands.some((c) => c.selector.includes('.justify-end') && c.matchCount === 2)).toBe(true);
  });

  test('synthesizeScopeCandidates climbs to tightest conversation container excluding sidebar', () => {
    const shell = new FakeElement('div', env.doc);
    shell.className = 'app-shell';
    const sidebar = new FakeElement('aside', env.doc);
    sidebar.textContent = 'History';
    const chat = new FakeElement('main', env.doc);
    chat.id = 'conversation';
    chat.scrollHeight = 1200;
    chat.clientHeight = 500;
    const p1 = new FakeElement('div', env.doc);
    p1.textContent = 'Prompt 1';
    const p2 = new FakeElement('div', env.doc);
    p2.textContent = 'Prompt 2';
    chat.append(p1, p2);
    shell.append(sidebar, chat);
    env.doc.body.appendChild(shell);

    const scopes = synthesizeScopeCandidates(p1 as unknown as Element, {
      primaryElements: [p1 as unknown as Element, p2 as unknown as Element],
      userAdjusted: false,
    });
    expect(scopes.length).toBeGreaterThan(0);
    expect(scopes[0]?.selector).toBe('#conversation');
  });
});
