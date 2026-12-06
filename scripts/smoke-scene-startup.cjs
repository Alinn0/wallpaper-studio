'use strict';
// Real Chromium IndexedDB across two browser processes, with an isolated temporary profile.
const fs = require('fs'), os = require('os'), path = require('path'), http = require('http');
const { spawn } = require('child_process');
const WebSocket = require('ws');
const helpers = require('../out/sceneStartupCache').SCENE_STARTUP_CACHE_JS;
const executable = process.argv[2];
if (!executable) throw Error('Pass a Chromium executable path.');
const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'wallpaper-startup-cache-'));
let report;
const test = async function(phase) {
    const check = (value, message) => { if (!value) throw Error(message); };
    const key = n => String(n).repeat(64);
    if (phase === '1') {
        await sceneStartupCache(window, key(1), new Uint8Array([42, 7]).buffer);
        check(new Uint8Array(await sceneStartupCache(window, key(1)))[0] === 42, 'cache round trip');
    } else {
        let reads = 0;
        window.readWallpaperBytes = async () => { reads++; return new Uint8Array([99]).buffer; };
        const signal = new AbortController().signal;
        const saved = await readWallpaperSceneBytes(window, { startupOnly: true, cacheKey: key(1), url: 'ws://expired' }, signal);
        check(new Uint8Array(saved)[0] === 42, 'bytes survive browser process restart');
        check(reads === 0, 'startup never dials expired host');
        try { await readWallpaperSceneBytes(window, { startupOnly: true, cacheKey: key(9) }, signal); throw Error('expected miss'); }
        catch (e) { check(e.message.includes('cache miss'), 'different content cannot reuse another scene'); }
        const config = { cacheKey: key(2), url: 'ws://current' };
        const live = await readWallpaperSceneBytes(window, config, signal);
        check(!await sceneStartupCache(window, key(2)), 'live bytes do not wait for or write disk');
        const state = { config, ready: true, startupWrite: prepareSceneStartupWrite(window, config, live) };
        structuredClone(live, { transfer: [live] });
        check(live.byteLength === 0, 'original buffer is detached');
        window.__wallpaperStudioSceneState = state;
        persistSceneStartupWrite(window, state);
        let cached;
        for (let attempt = 0; attempt < 100; attempt++) {
            cached = await sceneStartupCache(window, key(2));
            if (cached) break;
            await new Promise(resolve => setTimeout(resolve, 20));
        }
        check(cached && new Uint8Array(await cached.arrayBuffer())[0] === 99, 'snapshot persists after transfer and first frame');
        check(reads === 1, 'host loads current bytes');
        check(new Uint8Array(await readWallpaperSceneBytes(window, { startupOnly: true, cacheKey: key(2) }, signal))[0] === 99, 'host refresh persists bytes');
        for (let n = 3; n <= 7; n++) await sceneStartupCache(window, key(n), new Uint8Array([n]).buffer);
        check(!await sceneStartupCache(window, key(1)), 'cache eviction');
        const db = await openSceneStartupCache(window);
        const count = await new Promise(resolve => { const r = db.transaction('packages').objectStore('packages').count(); r.onsuccess = () => resolve(r.result); }); db.close();
        check(count === 5, 'bounded to five packages');
        await sceneStartupCache(window, key(8), { byteLength: 257 * 1024 * 1024 });
        check(!await sceneStartupCache(window, key(8)), 'oversized packages are not persisted');
        const cancelled = new AbortController(); cancelled.abort();
        try { await readWallpaperSceneBytes(window, { startupOnly: true, cacheKey: key(7) }, cancelled.signal); throw Error('expected abort'); }
        catch (e) { check(e.message.includes('cancelled'), 'cancelled startup stops'); }
        await readWallpaperSceneBytes({}, { cacheKey: key(8), url: 'ws://current' }, signal);
        check(reads === 2, 'unavailable IndexedDB does not block host loading');
    }
};
const server = http.createServer((req, res) => {
    if (req.method === 'POST') { let data = ''; req.on('data', chunk => data += chunk); req.on('end', () => { res.end('ok'); report(JSON.parse(data)); }); return; }
    const phase = req.url === '/2' ? '2' : '1';
    res.setHeader('Content-Type', 'text/html');
    res.end('<!doctype html><script>' + helpers + '\n(' + test.toString() + ')(' + JSON.stringify(phase) + ").then(()=>fetch('/result',{method:'POST',body:JSON.stringify({ok:true})})).catch(e=>fetch('/result',{method:'POST',body:JSON.stringify({error:e.stack})}));</script>");
});
async function main() {
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    for (const phase of [1, 2]) {
        let timer;
        const result = new Promise((resolve, reject) => { report = resolve; timer = setTimeout(() => reject(Error('Browser test timed out')), 30000); });
        const child = spawn(executable, ['--headless=new', '--no-first-run', '--no-default-browser-check', '--remote-debugging-port=0', '--user-data-dir=' + profile, 'http://127.0.0.1:' + server.address().port + '/' + phase], { windowsHide: true, stdio: 'ignore' });
        const exited = new Promise(resolve => child.once('exit', resolve));
        let value;
        try { value = await result; }
        finally {
            clearTimeout(timer);
            const port = fs.readFileSync(path.join(profile, 'DevToolsActivePort'), 'utf8').trim().split(/\r?\n/);
            const ws = new WebSocket('ws://127.0.0.1:' + port[0] + port[1]);
            await new Promise((resolve, reject) => { ws.once('open', resolve); ws.once('error', reject); });
            ws.send(JSON.stringify({ id: 1, method: 'Browser.close' }));
            await exited; ws.close();
        }
        if (!value.ok) throw Error(value.error);
        console.log('PASS real Chromium scene startup cache phase ' + phase);
    }
    console.log('Isolated browser profile:', profile);
}
main().catch(e => { console.error(e); process.exitCode = 1; }).finally(() => server.close());
