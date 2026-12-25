// Shared lightweight DOM & Chrome API mocks for native Vitest suites (zero jsdom dependency).

export interface FakeRect {
  left: number;
  top: number;
  width: number;
  height: number;
  right: number;
  bottom: number;
}

type Listener = (...args: any[]) => unknown;

export class FakeElement {
  nodeType = 1;
  tagName: string;
  id = '';
  className = '';
  hidden = false;
  tabIndex = -1;
  value = '';
  checked = false;
  type = '';
  href = '';
  title = '';
  scrollTop = 0;
  scrollLeft = 0;
  scrollHeight = 100;
  clientHeight = 100;
  scrollWidth = 100;
  clientWidth = 100;
  offsetWidth = 120;
  offsetHeight = 28;
  offsetParent: FakeElement | null = null;
  parentElement: FakeElement | null = null;
  parentNode: FakeElement | null = null;
  ownerDocument: FakeDocument | null = null;
  shadowRoot: FakeElement | null = null;
  contentDocument: FakeDocument | null = null;
  children: FakeElement[] = [];
  childNodes: Array<FakeElement | FakeTextNode> = [];
  dataset: Record<string, string> = {};
  attrs = new Map<string, string>();
  listeners = new Map<string, Set<Listener>>();
  styleMap = new Map<string, string>();
  _text = '';
  _rect: FakeRect = { left: 0, top: 0, width: 120, height: 28, right: 120, bottom: 28 };
  _computedStyle: Record<string, string> = {
    display: 'block',
    visibility: 'visible',
    opacity: '1',
    position: 'static',
    overflow: 'visible',
    overflowX: 'visible',
    overflowY: 'visible',
    clipPath: 'none',
    backgroundColor: 'rgb(255, 255, 255)',
  };
  _connected = true;
  _rootNode: FakeElement | FakeDocument | null = null;
  activeElement: FakeElement | null = null;
  host: FakeElement | null = null;
  adoptedStyleSheets: unknown[] = [];

  constructor(tag = 'div', ownerDoc: FakeDocument | null = null) {
    this.tagName = tag.toUpperCase();
    this.ownerDocument = ownerDoc;
    this.offsetParent = this;
  }

  get isConnected(): boolean {
    if (!this._connected) return false;
    let cur = this.parentElement;
    while (cur) {
      if (!cur._connected) return false;
      cur = cur.parentElement;
    }
    return true;
  }

  set isConnected(v: boolean) {
    this._connected = v;
  }

  get firstChild(): FakeElement | FakeTextNode | null {
    return this.childNodes[0] || null;
  }

  get childElementCount() {
    return this.children.length;
  }

  get textContent(): string {
    if (this.childNodes.length === 0) return this._text;
    return this.childNodes.map((c) => (c instanceof FakeTextNode ? c.nodeValue : c.textContent)).join('');
  }

  set textContent(v: string) {
    this._text = String(v ?? '');
    this.children = [];
    this.childNodes = this._text ? [new FakeTextNode(this._text, this)] : [];
  }

  get classList() {
    const tokens = () => this.className.split(/\s+/).filter(Boolean);
    return {
      get length() { return tokens().length; },
      [Symbol.iterator]() { return tokens()[Symbol.iterator](); },
      contains: (c: string) => tokens().includes(c),
      add: (...cs: string[]) => {
        const set = new Set(tokens());
        cs.forEach((c) => { if (c) set.add(c); });
        this.className = Array.from(set).join(' ');
      },
      remove: (...cs: string[]) => {
        const drop = new Set(cs);
        this.className = tokens().filter((t) => !drop.has(t)).join(' ');
      },
      toggle(c: string, force?: boolean) {
        const has = tokens().includes(c);
        const want = force === undefined ? !has : !!force;
        if (want && !has) this.add(c);
        else if (!want && has) this.remove(c);
        return want;
      },
    };
  }

  get style(): Record<string, any> {
    const styleMap = this.styleMap;
    return new Proxy(
      {
        setProperty(k: string, v: string) { styleMap.set(k, String(v)); },
        removeProperty(k: string) { styleMap.delete(k); },
        getPropertyValue(k: string) { return styleMap.get(k) || ''; },
      } as Record<string, any>,
      {
        get(target, prop: string) {
          if (prop in target) return target[prop];
          return styleMap.get(prop) || '';
        },
        set(_target, prop: string, val: string) {
          styleMap.set(prop, String(val));
          return true;
        },
      }
    );
  }

  setAttribute(name: string, value: string): void {
    const v = String(value);
    this.attrs.set(name, v);
    if (name === 'id') this.id = v;
    if (name === 'class') this.className = v;
    if (name.startsWith('data-')) {
      const camel = name.slice(5).replace(/-([a-z])/g, (_, ch) => ch.toUpperCase());
      this.dataset[camel] = v;
    }
  }

  getAttribute(name: string): string | null {
    if (name === 'id' && this.id) return this.id;
    if (name === 'class') return this.className || this.attrs.get('class') || null;
    if (name.startsWith('data-')) {
      const camel = name.slice(5).replace(/-([a-z])/g, (_, ch) => ch.toUpperCase());
      if (camel in this.dataset) return this.dataset[camel] ?? null;
    }
    return this.attrs.has(name) ? this.attrs.get(name)! : null;
  }

  removeAttribute(name: string): void {
    this.attrs.delete(name);
    if (name.startsWith('data-')) {
      const camel = name.slice(5).replace(/-([a-z])/g, (_, ch) => ch.toUpperCase());
      delete this.dataset[camel];
    }
  }

  appendChild<T extends FakeElement | FakeTextNode>(child: T): T {
    if (child instanceof FakeElement && child.parentElement) child.remove();
    child.parentElement = this;
    child.parentNode = this;
    if (child instanceof FakeElement) {
      this.children.push(child);
      child._rootNode = this._rootNode;
    }
    this.childNodes.push(child);
    return child;
  }

  insertBefore<T extends FakeElement | FakeTextNode>(child: T, ref: FakeElement | FakeTextNode | null): T {
    if (!ref) return this.appendChild(child);
    if (child instanceof FakeElement && child.parentElement) child.remove();
    child.parentElement = this;
    child.parentNode = this;
    const cnIdx = this.childNodes.indexOf(ref);
    if (cnIdx >= 0) this.childNodes.splice(cnIdx, 0, child);
    else this.childNodes.push(child);
    if (child instanceof FakeElement) {
      const cIdx = ref instanceof FakeElement ? this.children.indexOf(ref) : -1;
      if (cIdx >= 0) this.children.splice(cIdx, 0, child);
      else this.children.push(child);
      child._rootNode = this._rootNode;
    }
    return child;
  }

  append(...nodes: Array<FakeElement | FakeTextNode | string>): void {
    for (const n of nodes) {
      if (typeof n === 'string') this.appendChild(new FakeTextNode(n, this));
      else this.appendChild(n);
    }
  }

  replaceChildren(...nodes: Array<FakeElement | FakeTextNode | string>): void {
    for (const c of this.children) { c.parentElement = null; c.parentNode = null; }
    this.children = [];
    this.childNodes = [];
    this._text = '';
    this.append(...nodes);
  }

  remove(): void {
    if (this.parentElement) {
      this.parentElement.children = this.parentElement.children.filter((c) => c !== this);
      this.parentElement.childNodes = this.parentElement.childNodes.filter((c) => c !== this);
      this.parentElement = null;
      this.parentNode = null;
    }
    this._connected = false;
  }

  contains(other: any): boolean {
    let cur = other;
    while (cur) {
      if (cur === this) return true;
      cur = cur.parentElement || cur.parentNode;
    }
    return false;
  }

  getRootNode(): FakeElement | FakeDocument {
    if (this._rootNode) return this._rootNode;
    let cur = this.parentElement;
    if (!cur) return this.ownerDocument || this;
    while (cur.parentElement) cur = cur.parentElement;
    return cur._rootNode || this.ownerDocument || cur;
  }

  attachShadow(_init: { mode: 'open' | 'closed' }): FakeElement {
    const sr = new FakeElement('#shadow-root', this.ownerDocument);
    sr.host = this;
    sr._rootNode = sr;
    return sr;
  }

  setRect(r: Partial<FakeRect>): void {
    const left = r.left ?? this._rect.left;
    const top = r.top ?? this._rect.top;
    const width = r.width ?? this._rect.width;
    const height = r.height ?? this._rect.height;
    this._rect = { left, top, width, height, right: r.right ?? left + width, bottom: r.bottom ?? top + height };
    this.offsetWidth = width;
    this.offsetHeight = height;
  }

  getBoundingClientRect(): FakeRect {
    return { ...this._rect };
  }

  focus(): void {
    const root = this.getRootNode() as any;
    if (root) root.activeElement = this;
    if (this.ownerDocument) this.ownerDocument.activeElement = this;
  }

  scrollIntoView(): void {}
  scrollTo(opts?: { top?: number }): void {
    if (opts && typeof opts.top === 'number') this.scrollTop = opts.top;
  }
  setPointerCapture(): void {}
  releasePointerCapture(): void {}

  addEventListener(type: string, fn: Listener, opts?: any): void {
    if (!this.listeners.has(type)) this.listeners.set(type, new Set());
    this.listeners.get(type)!.add(fn);
    if (opts?.signal) {
      opts.signal.addEventListener('abort', () => this.removeEventListener(type, fn), { once: true });
    }
  }

  removeEventListener(type: string, fn: Listener): void {
    this.listeners.get(type)?.delete(fn);
  }

  dispatchEvent(ev: any): boolean {
    let stopped = false;
    const event = {
      type: ev.type,
      target: ev.target || this,
      currentTarget: this,
      preventDefault() {},
      stopPropagation() { stopped = true; },
      stopImmediatePropagation() { stopped = true; },
      composedPath: () => {
        const path: any[] = [];
        let cur: any = ev.target || this;
        while (cur) { path.push(cur); cur = cur.parentElement; }
        return path;
      },
      ...ev,
    };
    const fire = (node: FakeElement) => {
      event.currentTarget = node;
      const handlers = Array.from(node.listeners.get(event.type) || []);
      for (const fn of handlers) {
        fn.call(node, event);
        if (stopped) break;
      }
    };
    fire(this);
    let cur = this.parentElement;
    while (cur && !stopped) {
      fire(cur);
      cur = cur.parentElement;
    }
    return true;
  }

  click(): void {
    this.dispatchEvent({ type: 'click', target: this });
  }

  matches(selector: string): boolean {
    return matchesSelector(this, selector);
  }

  closest(selector: string): FakeElement | null {
    if (matchesSelector(this, selector)) return this;
    let cur = this.parentElement;
    while (cur) {
      if (matchesSelector(cur, selector)) return cur;
      cur = cur.parentElement;
    }
    return null;
  }

  querySelectorAll(selector: string): FakeElement[] {
    const out: FakeElement[] = [];
    const walk = (node: FakeElement) => {
      for (const child of node.children) {
        if (matchesSelector(child, selector)) out.push(child);
        walk(child);
      }
    };
    walk(this);
    return out;
  }

  querySelector(selector: string): FakeElement | null {
    return this.querySelectorAll(selector)[0] || null;
  }

  /** Live-count helper: walks children directly (never via querySelectorAll, so spies on it stay accurate). */
  getElementsByTagName(tag: string): FakeElement[] {
    const out: FakeElement[] = [];
    const want = String(tag).toLowerCase();
    const walk = (node: FakeElement) => {
      for (const child of node.children) {
        if (want === '*' || child.tagName.toLowerCase() === want) out.push(child);
        walk(child);
      }
    };
    walk(this);
    return out;
  }

  compareDocumentPosition(other: FakeElement): number {
    if (this === other) return 0;
    const rootA = this.getRootNode();
    const rootB = other.getRootNode();
    if (rootA !== rootB) return 1; // DOCUMENT_POSITION_DISCONNECTED
    const order: FakeElement[] = [];
    const walk = (n: FakeElement) => {
      order.push(n);
      for (const c of n.children) walk(c);
    };
    const rootEl = rootA instanceof FakeDocument ? rootA.documentElement : (rootA as FakeElement);
    walk(rootEl);
    const iA = order.indexOf(this);
    const iB = order.indexOf(other);
    if (iA < 0 || iB < 0) return 1;
    return iA < iB ? 4 : 2;
  }
}

export class FakeTextNode {
  nodeType = 3;
  nodeValue: string;
  parentElement: FakeElement | null;
  parentNode: FakeElement | null;
  constructor(value: string, parent: FakeElement | null = null) {
    this.nodeValue = value;
    this.parentElement = parent;
    this.parentNode = parent;
  }
}

export class FakeDocumentFragment extends FakeElement {
  constructor(ownerDoc: FakeDocument | null = null) {
    super('#fragment', ownerDoc);
    this.nodeType = 11;
  }
  override querySelector(selector: string): FakeElement | null {
    // Syntax check only when called on empty fragment by isValidCssSelector
    if (/^[>+~]|[[(]$|\s{0,}\.\d|invalid!!|\[\[/.test(selector)) {
      throw new SyntaxError(`Invalid selector: ${selector}`);
    }
    return super.querySelector(selector);
  }
}

function matchSingleSimple(el: FakeElement, part: string): boolean {
  const s = part.trim();
  if (!s) return false;
  if (s === '*') return true;
  if (s.includes(':not(')) {
    const m = /^([^:]*):not\(([^)]+)\)$/.exec(s);
    if (m) {
      const baseOk = !m[1] || matchSingleSimple(el, m[1]);
      return baseOk && !matchSingleSimple(el, m[2] ?? '');
    }
  }
  let rest = s;
  // Extract attribute selectors [attr] or [attr="val"] or [attr*="val" i]
  const attrChecks: Array<() => boolean> = [];
  rest = rest.replace(/\[([^\]]+)\]/g, (_, inner: string) => {
    const eqIdx = inner.indexOf('=');
    if (eqIdx < 0) {
      const attrName = inner.trim();
      attrChecks.push(() => el.getAttribute(attrName) !== null || (attrName === 'hidden' && el.hidden));
    } else {
      const isContains = inner[eqIdx - 1] === '*';
      const attrName = inner.slice(0, isContains ? eqIdx - 1 : eqIdx).trim();
      let rawVal = inner.slice(eqIdx + 1).trim();
      const ci = /\s+i$/i.test(rawVal);
      if (ci) rawVal = rawVal.replace(/\s+i$/i, '').trim();
      const val = rawVal.replace(/^["']|["']$/g, '');
      attrChecks.push(() => {
        const actual = el.getAttribute(attrName);
        if (actual == null) return false;
        const a = ci ? actual.toLowerCase() : actual;
        const b = ci ? val.toLowerCase() : val;
        return isContains ? a.includes(b) : a === b;
      });
    }
    return '';
  });

  // Extract classes and id
  const idMatch = rest.match(/#([A-Za-z0-9_\\:-]+)/);
  if (idMatch) {
    const expectedId = (idMatch[1] ?? '').replace(/\\/g, '');
    if (el.id !== expectedId) return false;
    rest = rest.replace(idMatch[0], '');
  }
  const classMatches = [...rest.matchAll(/\.([A-Za-z0-9_\\:-]+)/g)];
  for (const cm of classMatches) {
    const expectedClass = (cm[1] ?? '').replace(/\\/g, '');
    if (!el.classList.contains(expectedClass)) return false;
  }
  rest = rest.replace(/\.[A-Za-z0-9_\\:-]+/g, '');
  // Strip :nth-of-type(...)
  rest = rest.replace(/:nth-of-type\(\d+\)/g, '').trim();

  if (rest && el.tagName.toLowerCase() !== rest.toLowerCase()) return false;
  return attrChecks.every((fn) => fn());
}

function tokenizeSelectorChain(selector: string): string[] {
  // Split on whitespace / `>` OUTSIDE `[...]` brackets so `[aria-label*="send" i]` stays one token.
  const tokens: string[] = [];
  let buf = '';
  let bracketDepth = 0;
  for (const ch of selector) {
    if (ch === '[') bracketDepth++;
    else if (ch === ']' && bracketDepth > 0) bracketDepth--;
    if (bracketDepth === 0 && ch === '>') {
      if (buf.trim()) tokens.push(buf.trim());
      tokens.push('>');
      buf = '';
    } else if (bracketDepth === 0 && /\s/.test(ch)) {
      if (buf.trim()) {
        tokens.push(buf.trim());
        buf = '';
      }
    } else {
      buf += ch;
    }
  }
  if (buf.trim()) tokens.push(buf.trim());
  return tokens;
}

function matchChain(el: FakeElement, selector: string): boolean {
  const tokens = tokenizeSelectorChain(selector.trim());
  if (!tokens.length) return false;
  // Walk right-to-left
  let cur: FakeElement | null = el;
  let i = tokens.length - 1;
  if (!matchSingleSimple(cur, tokens[i] ?? '')) return false;
  i--;
  while (i >= 0) {
    if (tokens[i] === '>') {
      i--;
      cur = cur?.parentElement || null;
      if (!cur || !matchSingleSimple(cur, tokens[i] ?? '')) return false;
      i--;
    } else {
      let anc: FakeElement | null = cur?.parentElement || null;
      while (anc && !matchSingleSimple(anc, tokens[i] ?? '')) anc = anc.parentElement;
      if (!anc) return false;
      cur = anc;
      i--;
    }
  }
  return true;
}

export function matchesSelector(el: FakeElement, selectorList: string): boolean {
  return selectorList.split(',').some((sel) => matchChain(el, sel));
}

export class FakeDocument {
  nodeType = 9;
  documentElement: FakeElement;
  body: FakeElement;
  hidden = false;
  readyState = 'complete';
  activeElement: FakeElement | null = null;
  listeners = new Map<string, Set<Listener>>();

  constructor() {
    this.documentElement = new FakeElement('html', this);
    this.body = new FakeElement('body', this);
    this.documentElement.appendChild(this.body);
  }

  createElement(tag: string): FakeElement {
    return new FakeElement(tag, this);
  }
  createElementNS(_ns: string, tag: string): FakeElement {
    return new FakeElement(tag, this);
  }
  createTextNode(text: string): FakeTextNode {
    return new FakeTextNode(text, null);
  }
  createDocumentFragment(): FakeDocumentFragment {
    return new FakeDocumentFragment(this);
  }
  getElementById(id: string): FakeElement | null {
    return this.documentElement.querySelector(`#${id}`);
  }
  querySelector(sel: string): FakeElement | null {
    return this.documentElement.querySelector(sel);
  }
  querySelectorAll(sel: string): FakeElement[] {
    return this.documentElement.querySelectorAll(sel);
  }
  getElementsByTagName(tag: string): FakeElement[] {
    const all = [this.documentElement, ...this.documentElement.getElementsByTagName(tag)];
    const want = String(tag).toLowerCase();
    return want === '*' ? all : all.filter((e) => e.tagName.toLowerCase() === want);
  }
  contains(el: any): boolean {
    return this.documentElement.contains(el);
  }
  elementsFromPoint(): FakeElement[] {
    return [];
  }
  addEventListener(type: string, fn: Listener, opts?: any): void {
    if (!this.listeners.has(type)) this.listeners.set(type, new Set());
    this.listeners.get(type)!.add(fn);
    if (opts?.signal) {
      opts.signal.addEventListener('abort', () => this.removeEventListener(type, fn), { once: true });
    }
  }
  removeEventListener(type: string, fn: Listener): void {
    this.listeners.get(type)?.delete(fn);
  }
  dispatchEvent(ev: any): void {
    for (const fn of Array.from(this.listeners.get(ev.type) || [])) fn(ev);
  }
}

export function installDomEnv(url = 'https://example.com/article') {
  const doc = new FakeDocument();
  const winListeners = new Map<string, Set<Listener>>();
  const parsed = new URL(url);
  const loc = {
    href: parsed.href,
    origin: parsed.origin,
    protocol: parsed.protocol,
    host: parsed.host,
    hostname: parsed.hostname,
    reload() {},
  };

  const rafQueue: Array<() => void> = [];
  let rafId = 1;
  let darkScheme = false;
  const mqlListeners = new Set<() => void>();

  const win: any = {
    innerWidth: 1280,
    innerHeight: 800,
    scrollX: 0,
    scrollY: 0,
    pageXOffset: 0,
    pageYOffset: 0,
    location: loc,
    document: doc,
    getComputedStyle(el: FakeElement) {
      return el?._computedStyle || { display: 'block', visibility: 'visible', opacity: '1', position: 'static' };
    },
    matchMedia(_q: string) {
      return {
        get matches() { return darkScheme; },
        addEventListener(_t: string, fn: () => void) { mqlListeners.add(fn); },
        removeEventListener(_t: string, fn: () => void) { mqlListeners.delete(fn); },
      };
    },
    scrollTo(opts?: { top?: number }) {
      if (opts && typeof opts.top === 'number') win.scrollY = opts.top;
    },
    getSelection: () => ({ isCollapsed: true }),
    addEventListener(type: string, fn: Listener, opts?: any) {
      if (!winListeners.has(type)) winListeners.set(type, new Set());
      winListeners.get(type)!.add(fn);
      if (opts?.signal) {
        opts.signal.addEventListener('abort', () => win.removeEventListener(type, fn), { once: true });
      }
    },
    removeEventListener(type: string, fn: Listener) {
      winListeners.get(type)?.delete(fn);
    },
    dispatchEvent(ev: any) {
      for (const fn of Array.from(winListeners.get(ev.type) || [])) fn(ev);
    },
  };

  (globalThis as any).document = doc;
  (globalThis as any).window = win;
  (globalThis as any).location = loc;
  (globalThis as any).Node = class FakeNode {
    static ELEMENT_NODE = 1;
    static TEXT_NODE = 3;
  };
  (globalThis as any).requestAnimationFrame = (cb: () => void) => {
    rafQueue.push(cb);
    return rafId++;
  };
  (globalThis as any).cancelAnimationFrame = () => {};

  return {
    doc,
    win,
    loc,
    flushRaf() {
      let guard = 0;
      while (rafQueue.length && guard++ < 50) rafQueue.shift()!();
    },
    setDarkScheme(v: boolean) {
      darkScheme = v;
      mqlListeners.forEach((fn) => fn());
    },
  };
}

export function installChromeMock(initialStorage: Record<string, any> = {}) {
  const store: Record<string, any> = { ...initialStorage };
  const storageListeners = new Set<(changes: any, area: string) => void>();
  const runtimeMsgListeners = new Set<(msg: any, sender: any, sendResponse: (r?: any) => void) => any>();
  const tabs: Array<{ id: number; url: string }> = [];
  const iconCalls: any[] = [];
  const titleCalls: any[] = [];
  const badgeCalls: any[] = [];
  const execScriptCalls: any[] = [];
  const tabMessages: Array<{ tabId: number; msg: any }> = [];
  const runtimeMessages: any[] = [];
  let storageGetCount = 0;
  let tabMessageHandler: ((tabId: number, msg: any) => any) | null = null;
  let runtimeMessageHandler: ((msg: any) => any) | null = null;

  const chromeMock: any = {
    runtime: {
      id: 'ext-test-id',
      lastError: null,
      getURL: (p: string) => `chrome-extension://ext-test-id/${String(p || '').replace(/^\/+/, '')}`,
      sendMessage: async (msg: any) => {
        runtimeMessages.push(msg);
        if (runtimeMessageHandler) return runtimeMessageHandler(msg);
        return { ok: true };
      },
      onMessage: {
        addListener: (fn: any) => runtimeMsgListeners.add(fn),
        removeListener: (fn: any) => runtimeMsgListeners.delete(fn),
      },
      onInstalled: { addListener: () => {} },
      onStartup: { addListener: () => {} },
    },
    storage: {
      local: {
        get: async (keys: string[]) => {
          storageGetCount++;
          const out: Record<string, any> = {};
          for (const k of keys) {
            if (k in store) out[k] = structuredClone(store[k]);
          }
          return out;
        },
        set: async (obj: Record<string, any>) => {
          const changes: Record<string, { oldValue: any; newValue: any }> = {};
          for (const [k, v] of Object.entries(obj)) {
            changes[k] = { oldValue: store[k], newValue: structuredClone(v) };
            store[k] = structuredClone(v);
          }
          for (const fn of storageListeners) fn(changes, 'local');
        },
      },
      onChanged: {
        addListener: (fn: any) => storageListeners.add(fn),
        removeListener: (fn: any) => storageListeners.delete(fn),
      },
    },
    action: {
      onClicked: { addListener: () => {} },
      setIcon: async (opts: any) => { iconCalls.push(opts); },
      setTitle: async (opts: any) => { titleCalls.push(opts); },
      setBadgeText: async (opts: any) => { badgeCalls.push(opts); },
      setBadgeBackgroundColor: async () => {},
    },
    tabs: {
      onActivated: { addListener: () => {} },
      onUpdated: { addListener: () => {} },
      onCreated: { addListener: () => {} },
      onRemoved: { addListener: () => {} },
      get: async (id: number) => tabs.find((t) => t.id === id) || null,
      query: async () => [...tabs],
      create: async (opts: any) => ({ id: tabs.length + 1, url: opts.url }),
      sendMessage: async (tabId: number, msg: any) => {
        tabMessages.push({ tabId, msg });
        if (tabMessageHandler) return tabMessageHandler(tabId, msg);
        return undefined;
      },
    },
    scripting: {
      executeScript: async (opts: any) => {
        execScriptCalls.push(opts);
        return [];
      },
    },
    i18n: {
      getMessage: (key: string) => key,
    },
  };

  (globalThis as any).chrome = chromeMock;

  return {
    chrome: chromeMock,
    store,
    tabs,
    iconCalls,
    titleCalls,
    badgeCalls,
    execScriptCalls,
    tabMessages,
    runtimeMessages,
    getStorageGetCount: () => storageGetCount,
    setTabMessageHandler: (fn: (tabId: number, msg: any) => any) => { tabMessageHandler = fn; },
    setRuntimeMessageHandler: (fn: (msg: any) => any) => { runtimeMessageHandler = fn; },
    emitStorageChange: (changes: Record<string, any>) => {
      for (const fn of storageListeners) fn(changes, 'local');
    },
    dispatchRuntimeMessage: (msg: any, sender: any = { id: 'ext-test-id' }) =>
      new Promise<any>((resolve) => {
        for (const fn of runtimeMsgListeners) fn(msg, sender, resolve);
      }),
  };
}
