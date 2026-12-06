/** Workbench-origin IndexedDB survives host restarts; the sandboxed iframe never opens it. */
export const SCENE_STARTUP_CACHE_JS = String.raw`
function openSceneStartupCache(w) {
    return new Promise(function(resolve, reject) {
        if (!w.indexedDB) { reject(Error('Scene startup cache unavailable')); return; }
        const request = w.indexedDB.open('wallpaper-studio-scenes-v1', 1);
        let abandoned = false;
        const timer = setTimeout(function() { abandoned = true; reject(Error('Scene startup cache timed out')); }, 1500);
        request.onupgradeneeded = function() { request.result.createObjectStore('packages', { keyPath: 'key' }); };
        request.onerror = function() { clearTimeout(timer); reject(request.error); };
        request.onblocked = function() { abandoned = true; clearTimeout(timer); reject(Error('Scene startup cache blocked')); };
        request.onsuccess = function() { clearTimeout(timer); const db = request.result; if (abandoned) { db.close(); return; } db.onversionchange = () => db.close(); resolve(db); };
    });
}
async function sceneStartupCache(w, key, bytes) {
    if (!/^[a-f0-9]{64}$/.test(key || '')) return;
    // Bounded disk cache: five packages and 256 MiB total. Oversized scenes use the host.
    const limit = 256 * 1024 * 1024;
    if (bytes && (bytes.size === undefined ? bytes.byteLength : bytes.size) > limit) return;
    const db = await openSceneStartupCache(w);
    try {
        return await new Promise(function(resolve, reject) {
            const tx = db.transaction('packages', bytes ? 'readwrite' : 'readonly');
            const store = tx.objectStore('packages');
            let result;
            const deadline = setTimeout(() => { tx.abort(); }, 5000);
            tx.oncomplete = () => { clearTimeout(deadline); resolve(result); };
            tx.onerror = tx.onabort = () => { clearTimeout(deadline); reject(tx.error || Error('Scene startup cache failed')); };
            if (!bytes) {
                const request = store.get(key);
                request.onsuccess = function() {
                    const entry = request.result;
                    if (entry) { result = entry.bytes; }
                };
            } else {
                store.put({ key: key, bytes: bytes, usedAt: Date.now() });
                const entries = [];
                const cursor = store.openCursor();
                cursor.onsuccess = function() {
                    const current = cursor.result;
                    if (current) { const data = current.value.bytes; entries.push({ key: current.key, size: data.size === undefined ? data.byteLength : data.size, usedAt: current.value.usedAt }); current.continue(); return; }
                    entries.sort((a, b) => (b.key === key ? 1 : 0) - (a.key === key ? 1 : 0) || b.usedAt - a.usedAt);
                    let size = 0;
                    entries.forEach(function(entry, index) { size += entry.size; if (index >= 5 || size > limit) store.delete(entry.key); });
                };
            }
        });
    } finally { db.close(); }
}
async function readWallpaperSceneBytes(w, config, signal) {
    if (signal.aborted) throw Error('Scene load cancelled');
    if (config.startupOnly) {
        const saved = await sceneStartupCache(w, config.cacheKey);
        const bytes = saved && typeof saved.arrayBuffer === 'function' ? await saved.arrayBuffer() : saved;
        if (signal.aborted) throw Error('Scene load cancelled');
        if (!bytes) throw Error('Scene startup cache miss');
        return bytes;
    }
    const bytes = await readWallpaperBytes(w, config.url, signal);
    if (signal.aborted) throw Error('Scene load cancelled');
    return bytes;
}
// Blob snapshots survive transfer of the original ArrayBuffer. Only the current
// scene retains a snapshot; persistence starts after its real first frame.
function prepareSceneStartupWrite(w, config, bytes) {
    if (config.startupOnly || !/^[a-f0-9]{64}$/.test(config.cacheKey || '') || bytes.byteLength > 256 * 1024 * 1024) return null;
    try { return { key: config.cacheKey, bytes: new w.Blob([bytes]) }; } catch (error) { return null; }
}
function persistSceneStartupWrite(w, state) {
    const pending = state.startupWrite;
    state.startupWrite = null;
    if (!pending) return;
    // Yield so the first frame can be presented before opening the database.
    setTimeout(function() {
        if (w.__wallpaperStudioSceneState !== state || !state.ready || state.config.cacheKey !== pending.key) return;
        sceneStartupCache(w, pending.key, pending.bytes).catch(function() { /* Optional disk cache. */ });
    }, 100);
}
`;
