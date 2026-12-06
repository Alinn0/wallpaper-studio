import { SCENE_STARTUP_CACHE_JS } from './sceneStartupCache';
/** Pure injected helpers, exercised without writing or launching a workbench. */
export const SCENE_CONTINUITY_JS = SCENE_STARTUP_CACHE_JS + String.raw`
function notifyWallpaperRender(targetWindow, config, status, message) {
    if (!config || !config.receipt || config.__receiptSent || targetWindow.__wallpaperStudioLastReceipt === config.receipt) return;
    config.__receiptSent = true;
    targetWindow.__wallpaperStudioLastReceipt = config.receipt;
    try {
        const socket = new targetWindow.WebSocket(config.receipt);
        const deadline = setTimeout(function() { socket.close(); }, 5000);
        socket.onopen = function() { socket.send(JSON.stringify({ status: status, message: String(message || '').slice(0, 1000) })); };
        socket.onerror = function() { clearTimeout(deadline); };
        socket.onclose = function() { clearTimeout(deadline); };
    } catch (e) { console.error('[WallpaperStudio] Render confirmation failed:', e); }
}
function readWallpaperBytes(targetWindow, url, signal) {
    if (!/^wss?:/i.test(url)) {
        return targetWindow.fetch(url, { signal: signal }).then(function(response) {
            if (!response.ok) throw new Error('Wallpaper fetch failed: ' + response.status);
            return response.arrayBuffer();
        });
    }
    return new Promise(function(resolve, reject) {
        if (signal && signal.aborted) { reject(new Error('Wallpaper load cancelled')); return; }
        const socket = new targetWindow.WebSocket(url);
        socket.binaryType = 'arraybuffer';
        let settled = false;
        const timeout = setTimeout(function() { finish(new Error('Wallpaper transfer timed out')); }, 120000);
        function abort() { finish(new Error('Wallpaper load cancelled')); }
        function finish(error, bytes) {
            if (settled) return;
            settled = true;
            clearTimeout(timeout);
            if (signal) signal.removeEventListener('abort', abort);
            socket.onmessage = socket.onerror = socket.onclose = null;
            socket.close();
            if (error) reject(error); else resolve(bytes);
        }
        if (signal) signal.addEventListener('abort', abort, { once: true });
        socket.onmessage = function(event) {
            if (typeof event.data === 'string') { finish(new Error('Invalid wallpaper transfer')); return; }
            finish(null, event.data);
        };
        socket.onerror = function() { finish(new Error('Wallpaper cache connection failed')); };
        socket.onclose = function() { finish(new Error('Wallpaper transfer closed before completion')); };
    });
}
function recordWallpaperTiming(targetWindow, stage, duration) {
    const metrics = targetWindow.__wallpaperStudioPerformance || (targetWindow.__wallpaperStudioPerformance = { samples: [] });
    metrics.samples.push({ stage: stage, ms: Math.round(duration * 10) / 10, at: Date.now() });
    if (metrics.samples.length > 80) metrics.samples.shift();
}
function wallpaperSceneIdentity(config) {
    return JSON.stringify([config.cacheKey || config.url, config.properties || {}, config.project || null]);
}
function clearWallpaperPoster(targetWindow) {
    const image = targetWindow.document.getElementById('wallpaper-studio-startup-poster');
    if (image) image.remove();
}
`;
