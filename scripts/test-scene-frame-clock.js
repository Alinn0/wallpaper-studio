'use strict';
const assert = require('assert').strict;
const fs = require('fs');
const vm = require('vm');
const source = fs.readFileSync('resources/wallpaper-scene.js', 'utf8');
const clock = source.slice(source.indexOf('(function ensureFrameClock()'), source.indexOf('    const host ='));
let id = 0;
const native = new Map(), timers = new Map();
const box = { document: { hidden: false }, performance: { now: () => 1000 },
    requestAnimationFrame(fn) { const n = ++id; native.set(n, fn); return n; },
    cancelAnimationFrame(n) { native.delete(n); },
    setTimeout(fn, ms) { const n = ++id; timers.set(n, { fn, ms }); return n; },
    clearTimeout(n) { timers.delete(n); } };
box.window = box;
vm.runInNewContext(clock, box);
const fireNative = () => { const [n, fn] = native.entries().next().value; native.delete(n); fn(100); };
const fireTimer = () => { const [n, entry] = timers.entries().next().value; timers.delete(n); entry.fn(); };
let frames = 0;
box.requestAnimationFrame(() => frames++); fireNative();
assert.equal(frames, 1); assert.equal(timers.size, 0);
box.requestAnimationFrame(() => frames++); fireTimer();
assert.equal(frames, 2, 'callbacks queued after initial successful frames survive later native stalls');
assert.equal(native.size, 0); assert.equal(box.__wallpaperStudioFrameClockPatched, true);
const cancelled = box.requestAnimationFrame(() => frames++);
assert.ok([...timers.values()][0].ms < 34);
box.cancelAnimationFrame(cancelled); assert.equal(native.size, 0); assert.equal(timers.size, 0);
box.document.hidden = true;
box.requestAnimationFrame(() => frames++); fireTimer();
assert.equal(frames, 2, 'hidden window does not render from fallback timers');
box.document.hidden = false; fireTimer(); assert.equal(frames, 3);
box.requestAnimationFrame(() => frames++); fireNative();
assert.equal(frames, 4); assert.equal(box.__wallpaperStudioFrameClockPatched, false);
assert.equal(timers.size, 0); assert.equal(native.size, 0);
console.log('PASS scene frame clock: later stalls, pending callbacks, cancellation, hidden windows and native recovery');
