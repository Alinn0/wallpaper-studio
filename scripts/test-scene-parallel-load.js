'use strict';
const assert = require('assert').strict;
const vm = require('vm');
const { createWorkbenchRuntime } = require('../out/workbenchRuntime');
const runtime = createWorkbenchRuntime({ escapedDesktopUrl: '', webCssPath: '', cssFileName: '', workbenchJsName: '', relativePlaceholder: '', bootstrapCssFileName: '', perWindowBackground: false, sharedCssToken: '' });
const tick = () => new Promise(resolve => setImmediate(resolve));
function fixture() {
    const reads = [], messages = [], errors = [], frames = [];
    const w = { addEventListener() {}, removeEventListener() {}, document: {
        body: { prepend(frame) { frame.isConnected = true; frames.push(frame); } },
        createElement() { return { style: {}, setAttribute() {}, addEventListener() {}, removeEventListener() {}, remove() { this.isConnected = false; }, contentWindow: { postMessage(m) { messages.push(m); } } }; }
    } };
    const box = { AbortController, performance, console: { error() {}, warn() {} }, sceneRendererUrl: 'scene.html',
        prepareSceneStartupWrite() { return null; }, persistSceneStartupWrite() {}, attachScenePointer() {}, detachScenePointer() {}, clearWallpaperPoster() {}, recordWallpaperTiming() {},
        wallpaperSceneIdentity: c => JSON.stringify(c), notifyWallpaperRender() {},
        readWallpaperSceneBytes(_w, config, signal) { return new Promise((resolve, reject) => reads.push({ url: config.url, signal, resolve, reject })); }
    };
    const part = (a, b) => runtime.slice(runtime.indexOf(a), runtime.indexOf(b, runtime.indexOf(a)));
    vm.runInNewContext(part('function disposeScene(', '/**') + part('function sendScenePackage(', '// A6:'), box);
    const apply = (url, extra = {}) => box.applyScene(w, { ...extra, url, opacity: .5, blur: 0, blendMode: 'normal' }, () => {}, e => errors.push(e));
    const ready = () => { const s = w.__wallpaperStudioSceneState; s.messageHandler({ source: s.frame.contentWindow, data: { type: 'renderer-ready' } }); };
    return { box, w, reads, messages, errors, frames, apply, ready, loads: () => messages.filter(m => m.type === 'load') };
}
async function main() {
    const a = fixture(); a.apply('a');
    assert.equal(a.reads.length, 1, 'read starts before renderer-ready');
    assert.equal(a.frames[0].style.opacity, '0');
    a.apply('a'); assert.equal(a.reads.length, 1, 'same pending scene reuses request');
    a.reads[0].resolve(new ArrayBuffer(8)); await tick();
    assert.equal(a.loads().length, 0, 'bytes wait for renderer');
    a.ready(); a.ready(); assert.equal(a.loads().length, 1, 'ready sends once');
    assert.equal(a.w.__wallpaperStudioSceneState.pendingBytes, null);
    const b = fixture(); b.apply('a'); b.ready(); assert.equal(b.loads().length, 0);
    b.reads[0].resolve(new ArrayBuffer(8)); await tick(); assert.equal(b.loads().length, 1);
    const c = fixture(); c.apply('old'); c.apply('new');
    assert.ok(c.reads[0].signal.aborted);
    c.reads[0].resolve(new ArrayBuffer(8)); await tick(); c.ready(); assert.equal(c.loads().length, 0);
    c.reads[1].resolve(new ArrayBuffer(8)); await tick(); assert.equal(c.loads()[0].key, 'new');
    const d = fixture(); d.apply('old'); d.reads[0].resolve(new ArrayBuffer(8)); await tick();
    d.apply('new'); d.ready(); assert.equal(d.loads().length, 0, 'discard buffered old scene');
    d.box.disposeScene(d.w, true); d.reads[1].resolve(new ArrayBuffer(8)); await tick();
    assert.equal(d.loads().length, 0, 'disposed request cannot send');
    const e = fixture(); e.apply('bad'); e.reads[0].reject(Error('failed')); await tick();
    assert.equal(e.errors.length, 1); e.ready(); assert.equal(e.loads().length, 0);
    e.apply('bad'); assert.equal(e.reads.length, 2, 'failure can retry');
    const h = fixture();
    const key = 'a'.repeat(64);
    h.apply('old-port', { cacheKey: key, startupOnly: true });
    h.apply('new-port', { cacheKey: key });
    assert.equal(h.reads.length, 2, 'host immediately replaces an in-flight cache read');
    assert.ok(h.reads[0].signal.aborted, 'superseded cache read is cancelled');
    h.reads[0].reject(Error('cache evicted')); await tick();
    assert.equal(h.reads.length, 2, 'late cache failure cannot duplicate the host request');
    assert.equal(h.reads[1].url, 'new-port');
    h.reads[1].resolve(new ArrayBuffer(8)); await tick(); h.ready();
    const state = h.w.__wallpaperStudioSceneState;
    state.ready = true; state.loading = false;
    h.apply('another-port', { cacheKey: key, properties: { speed: 2 } });
    assert.equal(h.reads.length, 2, 'ready scene survives host port changes');
    assert.ok(h.messages.some(m => m.type === 'set-properties' && m.properties.speed === 2));
    h.apply('changed-port', { cacheKey: 'b'.repeat(64) });
    assert.equal(h.reads.length, 3, 'changed resource reloads');
    const late = fixture();
    late.apply('old-port', { cacheKey: key, startupOnly: true });
    late.apply('current-port', { cacheKey: key });
    late.reads[0].resolve(new ArrayBuffer(8)); await tick(); late.ready();
    assert.equal(late.loads().length, 0, 'late cache success cannot commit after host takeover');
    late.reads[1].resolve(new ArrayBuffer(8)); await tick();
    assert.equal(late.loads().length, 1);
    const buffered = fixture();
    buffered.apply('old-port', { cacheKey: key, startupOnly: true });
    buffered.reads[0].resolve(new ArrayBuffer(8)); await tick();
    buffered.apply('current-port', { cacheKey: key }); buffered.ready();
    assert.equal(buffered.reads.length, 1, 'already buffered cache bytes survive the host handshake');
    assert.equal(buffered.loads().length, 1);
    console.log('PASS parallel scene loading: both completion orders, reuse, cancellation, buffered replacement, disposal and retry');
}
main().catch(e => { console.error(e); process.exitCode = 1; });
