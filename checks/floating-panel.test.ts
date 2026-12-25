import { describe, test, expect, beforeEach } from 'vitest';
import { renderFloatingPanel } from '../src/ui/floating-panel.js';
import { createNavLock } from '../src/core/nav-lock.js';
import { installDomEnv, installChromeMock, FakeElement } from './test-env.js';

describe('floating-panel component', () => {
  let env: ReturnType<typeof installDomEnv>;

  beforeEach(() => {
    env = installDomEnv('https://example.com/article');
    installChromeMock();
  });

  function makeItems(specs: Array<{ text: string; level: number; source?: string }>) {
    return specs.map((s, idx) => {
      const el = new FakeElement(`h${s.level}`, env.doc);
      el.textContent = s.text;
      return { id: `toc-item-${idx}`, el: el as unknown as Element, text: s.text, level: s.level, source: s.source };
    });
  }

  test('renders single-row top toolbar, outline hierarchy, and supports append-only updateItems', () => {
    const mountTarget = new FakeElement('div', env.doc);
    env.doc.body.appendChild(mountTarget);
    const items = makeItems([
      { text: 'Intro', level: 1 },
      { text: 'Details', level: 2 },
    ]);

    const panel = renderFloatingPanel({
      items,
      side: 'right',
      mountTarget: mountTarget as unknown as HTMLElement,
      onPick: () => {},
      onSiteConfig: () => {},
      onToggleSide: () => {},
      onToggleListHidden: () => {},
      onTogglePin: () => {},
      skipAnimation: true,
    });

    const panelEl = mountTarget.querySelector('.toc-floating') as FakeElement;
    expect(panelEl.querySelectorAll('.toc-item').length).toBe(2);
    expect(panelEl.querySelector('.toc-pick-btn')).not.toBeNull();
    expect(panelEl.querySelector('.toc-config-btn')).not.toBeNull();
    expect(panelEl.querySelector('.toc-pin-btn')).not.toBeNull();

    // Identical content returns false (no-op)
    expect(panel.updateItems([...items], null)).toBe(false);

    // Append-only update preserves existing prefix DOM nodes
    const firstBtn = panelEl.querySelectorAll('.toc-item')[0];
    const extended = [...items, ...makeItems([{ text: 'Conclusion', level: 1 }])];
    expect(panel.updateItems(extended, null)).toBe(true);
    expect(panelEl.querySelectorAll('.toc-item').length).toBe(3);
    expect(panelEl.querySelectorAll('.toc-item')[0]).toBe(firstBtn);

    panel.remove();
  });

  test('hides custom-heading sub-items and fold toggles when promptsOnly is enabled', () => {
    const mountTarget = new FakeElement('div', env.doc);
    env.doc.body.appendChild(mountTarget);
    const items = makeItems([
      { text: 'Prompt 1', level: 1, source: 'custom' },
      { text: 'Answer Heading', level: 2, source: 'custom-heading' },
      { text: 'Prompt 2', level: 1, source: 'custom' },
    ]);

    const panel = renderFloatingPanel({
      items,
      side: 'right',
      mountTarget: mountTarget as unknown as HTMLElement,
      promptsOnly: false,
      onTogglePromptsOnly: () => {},
      skipAnimation: true,
    });

    const panelEl = mountTarget.querySelector('.toc-floating') as FakeElement;
    const promptsBtn = panelEl.querySelector('.toc-prompts-btn') as FakeElement;
    expect(promptsBtn.hidden).toBe(false);

    const rows = panelEl.querySelectorAll('.toc-item');
    expect(rows[0]?.querySelector('.toc-item-fold')?.hidden).toBe(false);

    // Enable promptsOnly: Answer Heading hidden AND fold toggle on Prompt 1 hidden
    panel.setPromptsOnly(true);
    expect(rows[1]?.hidden).toBe(true);
    expect(rows[0]?.querySelector('.toc-item-fold')?.hidden).toBe(true);

    panel.remove();
  });

  test('clicking an item locks navLock and invokes onNavigate; empty state shows Pick CTA', () => {
    const mountTarget = new FakeElement('div', env.doc);
    env.doc.body.appendChild(mountTarget);
    const navLock = createNavLock();
    const navigated: number[] = [];
    const items = makeItems([{ text: 'Section 1', level: 2 }]);

    const panel = renderFloatingPanel({
      items,
      navLock,
      mountTarget: mountTarget as unknown as HTMLElement,
      onNavigate: (_it, idx) => navigated.push(idx),
      onPick: () => {},
      skipAnimation: true,
    });

    const btn = mountTarget.querySelector('.toc-item') as FakeElement;
    btn.click();
    expect(navigated).toEqual([0]);
    expect(navLock.isLocked()).toBe(true);

    // Empty state renders pick CTA
    panel.updateItems([], null);
    expect(mountTarget.querySelector('.toc-empty-pick-btn')).not.toBeNull();

    panel.remove();
    navLock.destroy();
  });
});
