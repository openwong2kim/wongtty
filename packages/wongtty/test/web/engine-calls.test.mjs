// How often the front end calls into the engine binding while output streams: each call crosses from the front end's
// WebAssembly instance through JS into the engine's. A frame is one call; the events a parsed write left are one
// call each time they are taken.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { withPage } from './harness.mjs';

test('a streamed line takes its events in one engine call and its frame in one', { timeout: 60000 }, async () => {
  await withPage('modules.mjs', async (page) => {
    await page.waitForFunction(() => window.ready === true);
    const perLine = await page.evaluate(async () => {
      const frames = (n) => new Promise((resolve) => {
        const step = (left) => (left ? requestAnimationFrame(() => step(left - 1)) : resolve());
        step(n);
      });
      const term = new window.ox.Terminal({ cols: 80, rows: 24 });
      term.open(document.body.appendChild(document.createElement('div')));
      await new Promise((resolve) => term.write(Array.from({ length: 40 }, (_, i) => `line ${i}`).join('\r\n'), resolve));
      await frames(3);
      // Count every method and getter of the engine binding's Terminal, as the front end reaches them.
      const proto = window.engine.Terminal.prototype;
      const calls = new Map();
      const originals = [];
      for (const name of Object.getOwnPropertyNames(proto)) {
        if (name === 'constructor') continue;
        const original = Object.getOwnPropertyDescriptor(proto, name);
        const count = (f) => function (...args) {
          calls.set(name, (calls.get(name) ?? 0) + 1);
          return f.apply(this, args);
        };
        const patched = { ...original };
        if (typeof original.value === 'function') patched.value = count(original.value);
        if (original.get) patched.get = count(original.get);
        Object.defineProperty(proto, name, patched);
        originals.push([name, original]);
      }
      // Not counted: a write parses and reads the cursor and the scroll state (onCursorMove, onScroll); a frame reads
      // the terminal size.
      const AFTER_WRITE = new Set(['write', 'writeUntilHook', 'cursor', 'displayOffset', 'historyLength', 'modes', 'rows']);
      const SIZE = new Set(['cols', 'rows']);
      const perLine = [];
      try {
        const taken = (skip = new Set()) => {
          const out = Object.fromEntries([...calls].filter(([name]) => !skip.has(name)));
          calls.clear();
          return out;
        };
        for (let i = 0; i < 10; i++) {
          calls.clear();
          await new Promise((resolve) => term.write(`more ${i}\r\n`, resolve));
          const write = taken(AFTER_WRITE);
          await frames(2);
          perLine.push({ write, frame: taken(SIZE) });
        }
      } finally {
        for (const [name, original] of originals) Object.defineProperty(proto, name, original);
        term.dispose();
      }
      return perLine;
    });
    // The events are taken once per parsed chunk and once when the write is drained.
    assert.deepEqual(perLine, Array(10).fill({ write: { takeEventsView: 2 }, frame: { takeFrameView: 1 } }));
  });
});
