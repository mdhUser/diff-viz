import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { build } from 'esbuild';

const ROOT = path.resolve(import.meta.dirname, '..');
let importSequence = 0;

async function importBundled(entry, plugin) {
  const result = await build({
    entryPoints: [path.join(ROOT, entry)],
    bundle: true,
    format: 'esm',
    platform: 'node',
    write: false,
    logLevel: 'silent',
    plugins: plugin ? [plugin] : [],
  });
  const source = result.outputFiles[0].text;
  return import(`data:text/javascript;base64,${Buffer.from(source).toString('base64')}#${importSequence++}`);
}

const reactStubPlugin = {
  name: 'react-test-stubs',
  setup(builder) {
    builder.onResolve({ filter: /^react$/ }, () => ({ path: 'react', namespace: 'frontend-test' }));
    builder.onResolve({ filter: /^react\/jsx-runtime$/ }, () => ({ path: 'jsx', namespace: 'frontend-test' }));
    builder.onResolve({ filter: /^\.\/api$/ }, () => ({ path: 'api', namespace: 'frontend-test' }));
    builder.onLoad({ filter: /^react$/, namespace: 'frontend-test' }, () => ({
      contents: `
        const hooks = () => globalThis.__diffVizTestHooks;
        export const useState = (...args) => hooks().useState(...args);
        export const useRef = (...args) => hooks().useRef(...args);
        export const useEffect = (...args) => hooks().useEffect(...args);
        export const useMemo = (...args) => hooks().useMemo(...args);
        export const useCallback = (...args) => hooks().useCallback(...args);
        export const useContext = (...args) => hooks().useContext(...args);
        export const createContext = (defaultValue) => ({ Provider: 'ContextProvider', defaultValue });
      `,
      loader: 'js',
    }));
    builder.onLoad({ filter: /^jsx$/, namespace: 'frontend-test' }, () => ({
      contents: `
        export const Fragment = 'Fragment';
        export const jsx = (type, props) => ({ type, props });
        export const jsxs = jsx;
      `,
      loader: 'js',
    }));
    builder.onLoad({ filter: /^api$/, namespace: 'frontend-test' }, () => ({
      contents: `
        export const apiFetch = (...args) => globalThis.__diffVizTestApi(...args);
        export const describeResponseFailure = (response, detail) => detail || ('HTTP ' + response.status);
        export const responseErrorDetail = async () => undefined;
      `,
      loader: 'js',
    }));
  },
};

function createHookHarness() {
  const slots = [];
  let cursor = 0;
  let pendingEffects = [];

  function slot(initialize) {
    const index = cursor++;
    if (!slots[index]) slots[index] = initialize();
    return slots[index];
  }
  function sameDeps(left, right) {
    return left && right && left.length === right.length && left.every((value, index) => Object.is(value, right[index]));
  }

  const hooks = {
    useState(initial) {
      const state = slot(() => ({ value: typeof initial === 'function' ? initial() : initial }));
      return [state.value, (next) => { state.value = typeof next === 'function' ? next(state.value) : next; }];
    },
    useRef(initial) {
      return slot(() => ({ current: initial }));
    },
    useMemo(factory, deps) {
      const memo = slot(() => ({ deps: undefined, value: undefined }));
      if (!sameDeps(memo.deps, deps)) {
        memo.value = factory();
        memo.deps = deps;
      }
      return memo.value;
    },
    useCallback(callback, deps) {
      return hooks.useMemo(() => callback, deps);
    },
    useEffect(effect, deps) {
      const record = slot(() => ({ deps: undefined, cleanup: undefined }));
      if (!sameDeps(record.deps, deps)) {
        record.deps = deps;
        pendingEffects.push({ record, effect });
      }
    },
    useContext(context) {
      return context.defaultValue;
    },
  };

  return {
    render(component, props = { children: null }) {
      cursor = 0;
      pendingEffects = [];
      globalThis.__diffVizTestHooks = hooks;
      const tree = component(props);
      for (const { record, effect } of pendingEffects) {
        if (typeof record.cleanup === 'function') record.cleanup();
        record.cleanup = effect();
      }
      return tree;
    },
    cleanup() {
      for (const record of slots) {
        if (record && typeof record.cleanup === 'function') record.cleanup();
      }
    },
  };
}

function memoryStorage(initial = {}) {
  const values = new Map(Object.entries(initial));
  return {
    getItem: (key) => values.has(key) ? values.get(key) : null,
    setItem: (key, value) => { values.set(key, String(value)); },
    removeItem: (key) => { values.delete(key); },
  };
}

function settingsResponse(settings, initialized = true) {
  return { ok: true, json: async () => ({ ok: true, initialized, settings }) };
}

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((resolvePromise, rejectPromise) => {
    resolve = resolvePromise;
    reject = rejectPromise;
  });
  return { promise, resolve, reject };
}

async function flushRequests() {
  await Promise.resolve();
  await Promise.resolve();
  await new Promise((resolve) => setImmediate(resolve));
}

const { SettingsProvider } = await importBundled('web/src/settings.tsx', reactStubPlugin);
const { collapsedCommentAnchors, toggleCommentAnchorOverride } = await importBundled(
  'web/src/components/tabs/DiffTab.tsx',
);
const { trapDialogTabKey, restoreDialogFocus } = await importBundled('web/src/components/SettingsDialog.tsx');

test('settings from two pages save field patches without overwriting each other', async () => {
  const previousWindow = globalThis.window;
  const previousApi = globalThis.__diffVizTestApi;
  const hub = { language: null, diffLayout: 'unified', commentsExpanded: true };
  const patches = [];
  globalThis.__diffVizTestApi = async (_input, init = {}) => {
    if (init.method !== 'POST') return settingsResponse(hub);
    const patch = JSON.parse(init.body);
    patches.push(patch);
    Object.assign(hub, patch);
    return { ok: true };
  };
  const pages = [
    { hooks: createHookHarness(), storage: memoryStorage() },
    { hooks: createHookHarness(), storage: memoryStorage() },
  ];
  try {
    for (const page of pages) {
      globalThis.window = { localStorage: page.storage };
      page.tree = page.hooks.render(SettingsProvider);
    }
    await flushRequests();

    globalThis.window = { localStorage: pages[0].storage };
    pages[0].tree.props.value.updateSettings({ language: 'en' });
    globalThis.window = { localStorage: pages[1].storage };
    pages[1].tree.props.value.updateSettings({ diffLayout: 'split' });
    await flushRequests();

    assert.deepEqual(patches, [{ language: 'en' }, { diffLayout: 'split' }]);
    assert.deepEqual(hub, { language: 'en', diffLayout: 'split', commentsExpanded: true });
  } finally {
    for (const page of pages) page.hooks.cleanup();
    globalThis.window = previousWindow;
    globalThis.__diffVizTestApi = previousApi;
  }
});

test('a stale initial settings GET cannot replace newer UI state or localStorage', async () => {
  const previousWindow = globalThis.window;
  const previousApi = globalThis.__diffVizTestApi;
  const initialGet = deferred();
  const patches = [];
  const storage = memoryStorage({
    'diff-viz:settings:v1': JSON.stringify({ language: 'zh', diffLayout: 'unified', commentsExpanded: false }),
  });
  globalThis.window = { localStorage: storage };
  globalThis.__diffVizTestApi = async (_input, init = {}) => {
    if (init.method !== 'POST') return initialGet.promise;
    patches.push(JSON.parse(init.body));
    return { ok: true };
  };
  const hooks = createHookHarness();
  try {
    let tree = hooks.render(SettingsProvider);
    tree.props.value.updateSettings({ diffLayout: 'split' });
    const locallyEdited = { language: 'zh', diffLayout: 'split', commentsExpanded: false };
    assert.deepEqual(JSON.parse(storage.getItem('diff-viz:settings:v1')), locallyEdited);

    initialGet.resolve(settingsResponse({ language: 'en', diffLayout: 'unified', commentsExpanded: true }));
    await flushRequests();
    tree = hooks.render(SettingsProvider);

    assert.deepEqual(tree.props.value.settings, locallyEdited);
    assert.deepEqual(JSON.parse(storage.getItem('diff-viz:settings:v1')), locallyEdited);
    assert.deepEqual(patches, [{ diffLayout: 'split' }]);
  } finally {
    hooks.cleanup();
    globalThis.window = previousWindow;
    globalThis.__diffVizTestApi = previousApi;
  }
});

test('first-run migration publishes unedited cached fields after a local edit during GET', async () => {
  const previousWindow = globalThis.window;
  const previousApi = globalThis.__diffVizTestApi;
  const initialGet = deferred();
  const patches = [];
  const hub = { language: null, diffLayout: 'unified', commentsExpanded: true };
  const storage = memoryStorage({
    'diff-viz:settings:v1': JSON.stringify({ language: 'zh', diffLayout: 'unified', commentsExpanded: false }),
  });
  globalThis.window = { localStorage: storage };
  globalThis.__diffVizTestApi = async (_input, init = {}) => {
    if (init.method !== 'POST') return initialGet.promise;
    const patch = JSON.parse(init.body);
    patches.push(patch);
    Object.assign(hub, patch);
    return { ok: true };
  };
  const hooks = createHookHarness();
  try {
    let tree = hooks.render(SettingsProvider);
    tree.props.value.updateSettings({ diffLayout: 'split' });
    const locallyEdited = { language: 'zh', diffLayout: 'split', commentsExpanded: false };

    initialGet.resolve(settingsResponse({ language: null, diffLayout: 'unified', commentsExpanded: true }, false));
    await flushRequests();
    tree = hooks.render(SettingsProvider);

    assert.deepEqual(patches, [{ diffLayout: 'split' }, locallyEdited]);
    assert.deepEqual(hub, locallyEdited);
    assert.deepEqual(tree.props.value.settings, locallyEdited);
    assert.deepEqual(JSON.parse(storage.getItem('diff-viz:settings:v1')), locallyEdited);
  } finally {
    hooks.cleanup();
    globalThis.window = previousWindow;
    globalThis.__diffVizTestApi = previousApi;
  }
});

test('comment anchors preserve manual state across refresh and localize new/default states', () => {
  let overrides = new Map();
  assert.deepEqual([...collapsedCommentAnchors(['new:10'], true, overrides)], []);

  overrides = toggleCommentAnchorOverride(overrides, 'new:10', true);
  assert.deepEqual([...collapsedCommentAnchors(['new:10'], true, overrides)], ['new:10']);
  // A refreshed comments array has new container identities but stable anchors.
  assert.deepEqual([...collapsedCommentAnchors(new Set(['new:10']), true, overrides)], ['new:10']);
  // Newly arriving comments use the default instead of inheriting another anchor's state.
  assert.deepEqual([...collapsedCommentAnchors(['new:10', 'old:4'], true, overrides)], ['new:10']);

  // Changing the default reapplies it, then permits new explicit choices.
  assert.deepEqual([...collapsedCommentAnchors(['new:10', 'old:4'], false, overrides)], ['new:10', 'old:4']);
  overrides = toggleCommentAnchorOverride(overrides, 'new:10', false);
  assert.deepEqual([...collapsedCommentAnchors(['new:10', 'old:4'], false, overrides)], ['old:4']);
  assert.deepEqual([...collapsedCommentAnchors(['new:10', 'old:4'], true, overrides)], []);
});

function keyboardEvent(key, shiftKey = false) {
  return {
    key,
    shiftKey,
    defaultPrevented: false,
    preventDefault() { this.defaultPrevented = true; },
  };
}

test('settings dialog traps Tab and Shift+Tab, including focus outside the dialog', () => {
  const previousDocument = globalThis.document;
  const focus = [];
  const first = { focus: () => focus.push('first'), getAttribute: () => null };
  const middle = { focus: () => focus.push('middle'), getAttribute: () => null };
  const last = { focus: () => focus.push('last'), getAttribute: () => null };
  const dialog = {
    querySelectorAll: () => [first, middle, last],
    contains: (element) => [first, middle, last].includes(element),
    focus: () => focus.push('dialog'),
  };
  try {
    globalThis.document = { activeElement: last };
    const forward = keyboardEvent('Tab');
    trapDialogTabKey(forward, dialog);
    assert.equal(forward.defaultPrevented, true);
    assert.deepEqual(focus, ['first']);

    globalThis.document.activeElement = first;
    const backward = keyboardEvent('Tab', true);
    trapDialogTabKey(backward, dialog);
    assert.equal(backward.defaultPrevented, true);
    assert.deepEqual(focus, ['first', 'last']);

    globalThis.document.activeElement = middle;
    const natural = keyboardEvent('Tab');
    trapDialogTabKey(natural, dialog);
    assert.equal(natural.defaultPrevented, false);

    globalThis.document.activeElement = {};
    const escaped = keyboardEvent('Tab');
    trapDialogTabKey(escaped, dialog);
    assert.equal(escaped.defaultPrevented, true);
    assert.deepEqual(focus, ['first', 'last', 'first']);
  } finally {
    globalThis.document = previousDocument;
  }
});

test('settings dialog restores the previous focus only while it is connected', () => {
  let connectedFocusCount = 0;
  let removedFocusCount = 0;
  restoreDialogFocus({ isConnected: true, focus: () => { connectedFocusCount += 1; } });
  restoreDialogFocus({ isConnected: false, focus: () => { removedFocusCount += 1; } });
  restoreDialogFocus(null);
  assert.equal(connectedFocusCount, 1);
  assert.equal(removedFocusCount, 0);
});
