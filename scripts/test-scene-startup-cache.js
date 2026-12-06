'use strict';
const assert = require('assert').strict;
const vm = require('vm');
const { SCENE_STARTUP_CACHE_JS } = require('../out/sceneStartupCache');
async function main() {
    const timers = [];
    const box = { setTimeout: fn => { timers.push(fn); return timers.length; }, clearTimeout() {} };
    vm.runInNewContext(SCENE_STARTUP_CACHE_JS, box);
    const key = 'a'.repeat(64), signal = new AbortController().signal;
    let opened = 0;
    const target = { Blob, indexedDB: { open() { opened++; throw Error('blocked disk'); } } };
    box.readWallpaperBytes = async () => new Uint8Array([42, 7]).buffer;
    const config = { cacheKey: key, url: 'ws://current' };
    const bytes = await box.readWallpaperSceneBytes(target, config, signal);
    assert.equal(opened, 0, 'host bytes never wait for disk');
    const state = { ready: true, config, startupWrite: box.prepareSceneStartupWrite(target, config, bytes) };
    structuredClone(bytes, { transfer: [bytes] });
    assert.equal(bytes.byteLength, 0);
    assert.deepEqual([...new Uint8Array(await state.startupWrite.bytes.arrayBuffer())], [42, 7]);
    target.__wallpaperStudioSceneState = state;
    let writes = 0;
    box.sceneStartupCache = async () => { writes++; throw Error('quota'); };
    box.persistSceneStartupWrite(target, state);
    assert.equal(writes, 0, 'first frame callback only schedules persistence');
    assert.equal(state.startupWrite, null, 'state releases snapshot');
    timers.shift()(); await Promise.resolve();
    assert.equal(writes, 1, 'optional write failure is contained');
    state.startupWrite = box.prepareSceneStartupWrite(target, config, new ArrayBuffer(2));
    box.persistSceneStartupWrite(target, state);
    target.__wallpaperStudioSceneState = undefined;
    timers.shift()();
    assert.equal(writes, 1, 'disposed scenes skip delayed persistence');
    assert.equal(box.prepareSceneStartupWrite(target, { ...config, startupOnly: true }, new ArrayBuffer(2)), null);
    assert.equal(box.prepareSceneStartupWrite(target, config, { byteLength: 257 * 1024 * 1024 }), null);

    // Execute the real cache read against a transaction fixture: never write the package back.
    const reads = { setTimeout, clearTimeout };
    vm.runInNewContext(SCENE_STARTUP_CACHE_JS, reads);
    let mode, closed = false;
    reads.openSceneStartupCache = async () => ({
        transaction(_name, requestedMode) {
            mode = requestedMode;
            const tx = { objectStore: () => ({ get() {
                const request = {};
                queueMicrotask(() => { request.result = { bytes: new Uint8Array([9]).buffer }; request.onsuccess(); tx.oncomplete(); });
                return request;
            }, put() { throw Error('read attempted a write'); } }) };
            return tx;
        }, close() { closed = true; }
    });
    assert.equal(new Uint8Array(await reads.sceneStartupCache({}, key))[0], 9);
    assert.equal(mode, 'readonly'); assert.equal(closed, true);
    console.log('PASS startup cache: read-only, nonblocking host load, detached buffer snapshot, delayed write failure and disposal');
}
main().catch(error => { console.error(error); process.exitCode = 1; });
