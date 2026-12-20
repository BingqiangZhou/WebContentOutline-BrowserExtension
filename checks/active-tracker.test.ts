import { describe, test, expect, beforeEach } from 'vitest';
import { selectActiveByPosition, createActiveItemTracker } from '../src/core/active-item-tracker.js';
import { installDomEnv, FakeElement } from './test-env.js';

describe('active-item-tracker (single scroll-geometry engine)', () => {
  let env: ReturnType<typeof installDomEnv>;

  beforeEach(() => {
    env = installDomEnv('https://example.com/doc');
  });

  function makeItem(text: string, top: number, size = { width: 200, height: 24 }) {
    const el = new FakeElement('h2', env.doc);
    el.setRect({ left: 0, top, width: size.width, height: size.height });
    env.doc.body.appendChild(el);
    return { el: el as unknown as Element, text, level: 2 };
  }

  test('selectActiveByPosition picks the last item at or above 35% viewport threshold', () => {
    const items = [makeItem('A', -120), makeItem('B', 150), makeItem('C', 420)];
    expect(selectActiveByPosition(items)?.text).toBe('B');
  });

  test('selectActiveByPosition falls back to first measurable item when all sit below threshold', () => {
    const hidden = makeItem('Hidden', 10, { width: 0, height: 0 });
    const below = makeItem('Hero Below', 500);
    expect(selectActiveByPosition([hidden, below])?.text).toBe('Hero Below');
  });

  test('createActiveItemTracker responds to capture-phase scroll, honors isPaused, and cleans up on destroy', () => {
    const a = makeItem('A', 40);
    const b = makeItem('B', 500);
    let paused = false;
    const changes: number[] = [];

    const tracker = createActiveItemTracker({
      items: [a, b],
      isPaused: () => paused,
      onChange: (_item, idx) => changes.push(idx),
    });
    expect(changes).toEqual([0]);

    // Scroll so B enters reading threshold
    (b.el as unknown as FakeElement).setRect({ top: 100 });
    env.doc.dispatchEvent({ type: 'scroll' });
    env.flushRaf();
    expect(changes).toEqual([0, 1]);

    // While paused (e.g. navLock), scroll updates are ignored until recompute
    paused = true;
    (b.el as unknown as FakeElement).setRect({ top: 600 });
    env.doc.dispatchEvent({ type: 'scroll' });
    env.flushRaf();
    expect(changes).toEqual([0, 1]);

    paused = false;
    tracker.recompute(true);
    expect(changes).toEqual([0, 1, 0]);

    tracker.destroy();
    (b.el as unknown as FakeElement).setRect({ top: 100 });
    env.doc.dispatchEvent({ type: 'scroll' });
    env.flushRaf();
    expect(changes).toEqual([0, 1, 0]);
  });

  test('setItems preserves active element identity across rebuilds and resolves live position when DOM is replaced', () => {
    const a = makeItem('A', 40);
    const b = makeItem('B', 150);
    const changes: number[] = [];
    const tracker = createActiveItemTracker({
      items: [a, b],
      onChange: (_item, idx) => changes.push(idx),
    });
    expect(changes).toEqual([1]);

    // Same DOM element wrapped in a fresh item object: no redundant flicker
    tracker.setItems([{ ...a }, { ...b }]);
    expect(changes).toEqual([1]);

    // Brand-new DOM elements (SPA remount): resolves live position immediately
    const c = makeItem('C', 60);
    tracker.setItems([c]);
    expect(changes).toEqual([1, 0]);
    tracker.destroy();
  });
});
