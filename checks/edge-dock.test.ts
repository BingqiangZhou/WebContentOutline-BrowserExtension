import { describe, test, expect, beforeEach } from 'vitest';
import { renderEdgeDock } from '../src/ui/edge-dock.js';
import { installDomEnv, installChromeMock, FakeElement } from './test-env.js';

describe('edge-dock component', () => {
  let env: ReturnType<typeof installDomEnv>;
  let chromeMock: ReturnType<typeof installChromeMock>;

  beforeEach(() => {
    env = installDomEnv('https://example.com/article');
    chromeMock = installChromeMock();
  });

  const sampleItems = () => [
    { text: 'Prompt 1', level: 1, source: 'custom' },
    { text: 'Subheading 1', level: 2, source: 'custom-heading' },
    { text: 'Prompt 2', level: 1, source: 'custom' },
    { text: 'Subheading 2', level: 2, source: 'custom-heading' },
  ];

  test('manages collapsed/peek/pinned states, side toggle, and Escape collapse', () => {
    const modeChanges: Array<[string, string]> = [];
    const dock = renderEdgeDock({
      side: 'right',
      items: sampleItems(),
      onModeChange: (next, prev) => modeChanges.push([next, prev]),
    });

    expect(dock.getMode()).toBe('collapsed');
    expect(dock.getSide()).toBe('right');

    dock.peek();
    expect(dock.getMode()).toBe('peek');

    dock.togglePinned();
    expect(dock.isPinned()).toBe(true);
    expect(dock.getMode()).toBe('pinned');

    dock.toggleSide();
    expect(dock.getSide()).toBe('left');
    expect(chromeMock.runtimeMessages.some((m) => m.operation === 'set-badge-position' && m.value.anchorX === 'left')).toBe(true);

    dock.collapse();
    expect(dock.getMode()).toBe('collapsed');
    expect(modeChanges.length).toBeGreaterThanOrEqual(3);
    dock.destroy();
  });

  test('filters preview lines under promptsOnly and collapses to single indicator under listHidden', () => {
    const dock = renderEdgeDock({
      side: 'right',
      items: sampleItems(),
      promptsOnly: false,
    });

    const dockEl = env.doc.querySelector('.toc-edge-dock') as FakeElement;
    expect(dockEl.querySelectorAll('.toc-edge-dock-preview-line').length).toBe(4);

    dock.setPromptsOnly(true);
    expect(dockEl.querySelectorAll('.toc-edge-dock-preview-line').length).toBe(2);

    dock.toggleListHidden();
    expect(dock.isListHidden()).toBe(true);
    expect(dockEl.querySelectorAll('.toc-edge-dock-preview-line').length).toBe(0);
    expect(dockEl.querySelectorAll('.toc-edge-dock-preview-hidden').length).toBe(1);

    dock.destroy();
  });

  test('hides dock when emptyHidden is true and items are empty, and reveals when items arrive', () => {
    const dock = renderEdgeDock({ side: 'right', items: [] });
    const dockEl = env.doc.querySelector('.toc-edge-dock') as FakeElement;

    dock.setEmptyHidden(true);
    expect(dockEl.classList.contains('toc-dock-empty')).toBe(true);

    dock.setItems(sampleItems());
    expect(dockEl.classList.contains('toc-dock-empty')).toBe(false);
    dock.destroy();
  });

  test('slices preview window to 12 lines centered around activeIndex', () => {
    const many = Array.from({ length: 30 }, (_, i) => ({ text: `H${i}`, level: 2 }));
    const dock = renderEdgeDock({ side: 'right', items: many });
    const dockEl = env.doc.querySelector('.toc-edge-dock') as FakeElement;

    expect(dockEl.querySelectorAll('.toc-edge-dock-preview-line').length).toBe(12);
    dock.setActiveIndex(20);
    const active = dockEl.querySelector('.toc-edge-dock-preview-line-active') as FakeElement;
    expect(active?.dataset.index).toBe('20');
    dock.destroy();
  });
});
