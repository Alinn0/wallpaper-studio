(function() {
    // The renderer runs in an opaque-origin sandbox where Cache Storage is unavailable.
    // Hide the API so WebWallGL selects its in-memory bake cache instead.
    Object.defineProperty(globalThis, 'caches', { value: undefined, configurable: true });

    // Keep every queued callback recoverable, including callbacks queued before a stall.
    // Native rAF wins normally; visible but throttled iframes fall back to a 30 Hz clock.
    (function ensureFrameClock() {
        const nativeRequest = window.requestAnimationFrame.bind(window);
        const nativeCancel = window.cancelAnimationFrame.bind(window);
        const pending = new Map();
        let counter = 0;
        let fallback = false;
        window.requestAnimationFrame = function(callback) {
            const id = ++counter;
            const entry = {};
            pending.set(id, entry);
            function finish(native, now) {
                if (!pending.has(id)) return;
                if (!native && document.hidden) {
                    entry.timer = window.setTimeout(() => finish(false, performance.now()), 250);
                    return;
                }
                pending.delete(id);
                window.clearTimeout(entry.timer);
                nativeCancel(entry.native);
                fallback = !native;
                globalThis.__wallpaperStudioFrameClockPatched = fallback;
                callback(now);
            }
            entry.native = nativeRequest(now => finish(true, now));
            entry.timer = window.setTimeout(() => finish(false, performance.now()), fallback ? 1000 / 30 : 250);
            return id;
        };
        window.cancelAnimationFrame = function(id) {
            const entry = pending.get(id);
            if (!entry) return;
            pending.delete(id);
            nativeCancel(entry.native);
            window.clearTimeout(entry.timer);
        };
    })();

    const host = document.getElementById('scene-host');
    let token = '';
    let generation = 0;
    let scene;
    let targetFps = 60;
    let displayFps = 60;
    let capturing = false;
    function applyTargetFps(value, maximum) {
        if (Number.isFinite(maximum) && maximum >= 15) { displayFps = Math.round(maximum); }
        if (Number.isFinite(value)) { targetFps = Math.max(15, Math.round(value)); }
        if (scene) { scene.setFps(capturing ? 24 : Math.min(targetFps, displayFps)); }
    }
    /** 场景挂载前收到的最后一次指针，挂载后补发。 */
    let lastPointer;
    /** 最近一次生效的属性：setFit 会把 coverAlign 重置成居中，需要重新补上视角。 */
    let currentProperties = {};
    let lastPoster = '';
    let poster;
    let posterTimer;
    let mountChain = Promise.resolve();
    /** 宿主窗口显式上报的隐藏状态（undefined 表示尚未上报，退回本 iframe 的 document.hidden）。 */
    let hostHidden;
    /** 当前是否已对场景调用 pause()，避免重复 pause/resume。 */
    let scenePaused = false;
    /** 可见态渲染心跳看门狗定时器：兜底修复 WebWallGL 偶发 rt.raf 残留导致循环停摆。 */
    let watchdogTimer;
    /** 看门狗检测间隔（毫秒）。 */
    var WATCHDOG_INTERVAL_MS = 2000;
    /** 连续无帧输出超过该阈值判定为渲染停摆（毫秒）。 */
    var STALL_THRESHOLD_MS = 2500;
    /** 最近一次检测到停摆的时间戳，避免频繁重启。 */
    let lastWatchdogKickAt = 0;

    async function showPoster(value) {
        if (!value) throw new Error("Previous scene snapshot unavailable");
        if (posterTimer) clearTimeout(posterTimer);
        if (!poster) {
            poster = document.createElement('img');
            poster.setAttribute('aria-hidden', 'true');
            poster.style.cssText = 'position:fixed;inset:0;width:100%;height:100%;object-fit:fill;pointer-events:none;z-index:3';
            document.body.appendChild(poster);
        }
        poster.style.transition = 'none';
        poster.style.opacity = '1';
        poster.src = value;
        if (poster.decode) {
            let deadline;
            try {
                await Promise.race([poster.decode(), new Promise(function(_, reject) {
                    deadline = setTimeout(function() { reject(new Error('Scene snapshot decode timed out')); }, 3000);
                })]);
            } finally { clearTimeout(deadline); }
        }
        await nextPaint();
    }

    function dismissPoster(expectedGeneration) {
        if (!poster) return;
        const previous = poster;
        previous.style.transition = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches
            ? 'none' : 'opacity 180ms ease';
        previous.style.opacity = '0';
        posterTimer = setTimeout(function() {
            if (generation !== expectedGeneration || poster !== previous) return;
            previous.remove();
            poster = undefined;
            posterTimer = undefined;
        }, 200);
    }

    function capturePoster() {
        const canvas = host.querySelector('canvas');
        if (!canvas || !canvas.width || !canvas.height) return '';
        const size = fitThumbSize(canvas.width, canvas.height);
        const thumb = document.createElement('canvas');
        thumb.width = size.width;
        thumb.height = size.height;
        const context = thumb.getContext('2d');
        if (!context) return '';
        context.drawImage(canvas, 0, 0, size.width, size.height);
        // A WebGL drawing buffer can be cleared after composition. JPEG would turn
        // that transparent capture into an apparently valid solid black poster.
        if (context.getImageData) {
            const pixels = context.getImageData(0, 0, size.width, size.height).data;
            let hasPixels = false;
            for (let i = 3; i < pixels.length; i += 4) {
                if (pixels[i] > 0) { hasPixels = true; break; }
            }
            if (!hasPixels) return '';
        }
        return thumb.toDataURL('image/jpeg', 0.8);
    }

    function nextPaint() {
        return new Promise(function(resolve) {
            let done = false;
            let timer;
            function finish() { if (!done) { done = true; clearTimeout(timer); resolve(); } }
            timer = setTimeout(finish, 120);
            requestAnimationFrame(finish);
        });
    }

    /**
     * 判断当前渲染页面是否处于隐藏状态（优先采信宿主窗口上报的可见性）。
     *
     * @returns 隐藏时返回 true，可见时返回 false
     */
    function isSceneHidden() {
        if (typeof hostHidden === 'boolean') return hostHidden || document.hidden; // 宿主或 iframe 任一隐藏均视为不可见
        return !!document.hidden; // 未收到宿主状态时退回 iframe 自身可见性
    }

    /**
     * 启动可见态渲染心跳检测：若窗口可见但引擎连续超过阈值未出帧，先 pause 清掉残留 rt.raf 再 resume 重启循环。
     *
     * @returns 无
     */
    function startRenderWatchdog() {
        if (watchdogTimer) return; // 已在运行则不重复创建定时器
        watchdogTimer = setInterval(function() {
            if (!scene || capturing || isSceneHidden()) return; // 无场景、缩略图抓取或窗口隐藏时不干预
            if (typeof scene.getStats !== 'function') return; // 测试桩或旧版运行时无 getStats 时跳过
            try {
                const stats = scene.getStats(); // 读取引擎当前帧率与运行状态
                if (!stats || stats.running || stats.idle || stats.occluded) return; // 正常运行、静态空闲或被遮挡时不干预
                const now = performance.now(); // 获取当前高精度时间戳
                if (now - lastWatchdogKickAt < STALL_THRESHOLD_MS) return; // 冷却期内不重复拉起
                lastWatchdogKickAt = now; // 记录本次拉起时间
                scene.pause(); // 强制清理可能残留的失效 rt.raf 句柄
                scene.resume(); // 重置 frameGate 并重新调度渲染循环
                scenePaused = false; // 同步本地暂停状态为运行中
            } catch (e) { /* 忽略状态查询异常，避免影响主循环 */ }
        }, WATCHDOG_INTERVAL_MS);
    }

    /**
     * 停止可见态渲染心跳检测定时器。
     *
     * @returns 无
     */
    function stopRenderWatchdog() {
        if (!watchdogTimer) return; // 未启动时直接返回
        clearInterval(watchdogTimer); // 清除定时器
        watchdogTimer = undefined; // 复位句柄
    }

    /**
     * 按当前可见性同步场景暂停与恢复状态。
     *
     * @returns 无
     */
    function syncSceneVisibility() {
        if (!scene) return; // 尚未挂载场景时不处理
        if (isSceneHidden()) {
            if (!scenePaused) {
                scene.pause(); // 窗口不可见时暂停渲染
                scenePaused = true; // 记录已暂停状态
            }
            return; // 暂停后结束
        }
        scene.resume(); // 窗口恢复可见时无条件尝试恢复渲染（防止漏接 visibilitychange）
        scenePaused = false; // 同步为运行态
    }
    document.addEventListener('visibilitychange', syncSceneVisibility);
    window.addEventListener('focus', syncSceneVisibility);
    window.addEventListener('pageshow', syncSceneVisibility);

    /** 缩略图尺寸：首页和列表共用，背景渲染不会走这条截图链路。 */
    var THUMB_MAX_WIDTH = 640;
    var THUMB_MAX_HEIGHT = 360;

    function fitThumbSize(width, height) {
        if (!width || !height) { return { width: THUMB_MAX_WIDTH, height: THUMB_MAX_HEIGHT }; }
        var scale = Math.min(THUMB_MAX_WIDTH / width, THUMB_MAX_HEIGHT / height, 1);
        return {
            width: Math.max(1, Math.round(width * scale)),
            height: Math.max(1, Math.round(height * scale))
        };
    }

    function announceReady() {
        parent.postMessage({ type: 'renderer-ready' }, '*');
    }

    function readSlider(raw, fallback) {
        var n = Number(raw);
        return isFinite(n) ? n : fallback;
    }

    function applyViewOffset(properties) {
        if (properties) { currentProperties = properties; }
        var xRaw = readSlider(currentProperties.wallpaperstudio_pan_x, 100);
        var yRaw = readSlider(currentProperties.wallpaperstudio_pan_y, 100);

        // 0…200 → 0…1；100 为居中。对齐只改变 cover 的投影窗口，
        // 不改变宿主、canvas 或视觉缩放比例。
        var alignX = Math.max(0, Math.min(1, xRaw / 200));
        var alignY = Math.max(0, Math.min(1, yRaw / 200));

        host.style.position = 'relative';
        host.style.width = '100%';
        host.style.height = '100%';
        host.style.left = '0';
        host.style.top = '0';
        host.style.transformOrigin = '';
        host.style.transform = 'none';
        if (scene && typeof scene.setCoverAlign === 'function') {
            scene.setCoverAlign(alignX, alignY);
        }
    }

    /**
     * setFit() 内部会调用 resetCoverAlign() 把视口对齐打回居中；
     * 包一层在调用后重放用户视角，避免 fit 变更把 XY 结果吃掉。
     */
    function installFitGuard(instance) {
        if (!instance || instance.__wallpaperStudioFitGuard) { return; }
        if (typeof instance.setFit !== 'function') { return; }
        var originalSetFit = instance.setFit;
        try {
            instance.setFit = function(fit) {
                var result = originalSetFit.call(instance, fit);
                applyViewOffset();
                return result;
            };
            instance.__wallpaperStudioFitGuard = true;
        } catch (e) { /* 实例只读时放弃保护，不影响渲染 */ }
    }

    window.addEventListener('message', function(event) {
        if (event.source !== parent || !event.data) return;
        const message = event.data;
        // 指针消息不带 token：宿主每帧都可能推送，省掉一次字符串比较。
        if (message.type === 'pointer') {
            if (!message.pointer) return;
            // 场景还没挂好时先记住最后一次指针，挂载完成后再补一次，
            // 否则首帧会因为「没收到过鼠标」而停在正面/中心。
            if (!scene) {
                lastPointer = message.pointer;
                return;
            }
            const pointer = message.pointer;
            if (pointer.leave) {
                scene.pointerLeave();
            } else {
                scene.pushPointer(pointer.u, pointer.v, pointer.buttons, pointer.mods);
            }
            return;
        }
        // 渲染器是否就绪不能只靠启动时那一次 postMessage：宿主可能还没挂监听器，
        // 消息就丢了。宿主会周期性 ping，这里无条件应答。
        if (message.type === 'ping') {
            announceReady();
            return;
        }
        // 宿主窗口转发的可见性/焦点变化：沙箱 iframe 设了 pointer-events:none 不会触发 focus，
        // 必须由宿主主动通知恢复，防止最小化/切窗后永久停在暂停态。
        if (message.type === 'visibility') {
            hostHidden = !!message.hidden; // 更新宿主上报的隐藏状态
            syncSceneVisibility(); // 立即同步场景暂停或恢复
            return; // 处理完毕
        }
        if (message.type === 'set-properties') { applyTargetFps(message.targetFps, message.maxFps); }
        if (message.type === 'set-properties' && scene && message.properties) {
            scene.setProperties(message.properties);
            applyViewOffset(message.properties);
            if (!isSceneHidden() && scenePaused) { syncSceneVisibility(); } // 可见态下若仍处于暂停标记则顺带恢复
            return;
        }
        if (typeof message.token !== 'string') return;
        if (message.type === 'cancel-load' && message.token === token) {
            generation++;
            if (posterTimer) clearTimeout(posterTimer);
            if (poster) { poster.style.transition = 'none'; poster.style.opacity = '1'; }
            return;
        }
        if (message.type === 'dispose' && message.token === token) {
            generation++;
            stopRenderWatchdog(); // 销毁场景时停止心跳看门狗
            if (scene) {
                scene.destroy({ releasePkgCache: true });
                scene = undefined;
            }
            scenePaused = false; // 复位暂停标记
            token = '';
            currentProperties = {};
            lastPoster = '';
            if (posterTimer) clearTimeout(posterTimer);
            if (poster) poster.remove();
            poster = undefined;
            host.replaceChildren();
            return;
        }
        if (message.type !== 'load' || !message.bytes) return;
        const requestedGeneration = ++generation;
        token = message.token;
        // Serialize mounts: obsolete requests may finish, but cannot allocate a second live scene.
        mountChain = mountChain.catch(function() {}).then(function() {
            if (requestedGeneration !== generation) return;
            return loadScene(message, requestedGeneration);
        });
    });

    async function loadScene(message, currentGeneration) {
        const startedAt = performance.now();
        capturing = !!message.capture;
        targetFps = Number.isFinite(message.targetFps) ? Math.max(15, Math.round(message.targetFps)) : 60;
        displayFps = Number.isFinite(message.maxFps) && message.maxFps >= 15 ? Math.round(message.maxFps) : 60;
        if (!message.capture && scene) {
            let snapshot = lastPoster;
            try { snapshot = capturePoster() || snapshot; } catch (e) { /* Preserve the previous cached frame. */ }
            try { await showPoster(snapshot); }
            catch (error) {
                if (currentGeneration === generation) parent.postMessage({ type: 'scene-error', token: message.token, message: error.message }, '*');
                return; // Never destroy the last live scene without a decoded cover.
            }
            if (currentGeneration !== generation) return;
        }
        if (scene) {
            scene.destroy({ releasePkgCache: true });
            scene = undefined;
        }
        host.replaceChildren();
        let instance;
        try {
            const api = globalThis.WebWallGL;
            if (!api || typeof api.mount !== 'function' || typeof api.bytesSource !== 'function') {
                throw new Error('WebWallGL renderer failed to initialize.');
            }
            // Reuse the shared measured limit. Only the explicit panel action samples the display.
            // Thumbnail work is capped at 24 FPS and never runs a second live scene.
            instance = await api.mount(host, {
                source: api.bytesSource(
                    new Uint8Array(message.bytes),
                    // 必须带上 project.json 的属性声明：WebWallGL 只有拿到声明才会把
                    // setProperties() 的值写回 scene.json 的 {user: ...} 绑定，
                    // 否则画面不会变（值只进了脚本环境）。
                    message.project || { type: 'scene', file: 'scene.json', title: message.title },
                    'wallpaper-studio:' + message.key
                ),
                fit: 'cover',
                fps: message.capture ? 24 : Math.min(targetFps, displayFps),
                mountTimeoutMs: 30000,
                volume: 0,
                scripts: true,
                autoQuality: false, // 关闭 WebWallGL 自动降画质，防止低帧波动时自动缩减视频贴图分辨率或降档后处理特效
                properties: message.properties || {},
                onError: function(error) {
                    if (currentGeneration !== generation) return;
                    const errName = error && error.name ? String(error.name) : ''; // 提取错误类型名称
                    const errMsg = String(error && error.message || error); // 提取可读错误信息
                    const recoverable = !!(scene && !capturing) || errName === 'ContextLostError'; // 运行期上下文丢失或已挂载后的异常允许宿主自动重挂载
                    parent.postMessage({ type: 'scene-error', token: message.token, message: errMsg, recoverable: recoverable }, '*'); // 通知宿主发生错误及是否可恢复
                },
                bake: false
            });
            if (currentGeneration !== generation || token !== message.token) {
                instance.destroy({ releasePkgCache: true });
                return;
            }

            scene = instance;
            scenePaused = false; // 新挂载实例默认处于运行态
            lastWatchdogKickAt = performance.now(); // 初始化看门狗冷却起点，避免挂载初期误触发
            currentProperties = message.properties || {};
            applyViewOffset();
            installFitGuard(instance);
            // 阻止默认 contextlost 行为，确保浏览器允许后续重建 WebGL 上下文。
            const mountedCanvas = host.querySelector('canvas'); // 获取场景主画布
            if (mountedCanvas && typeof mountedCanvas.addEventListener === 'function') {
                mountedCanvas.addEventListener('webglcontextlost', function(event) {
                    if (event && typeof event.preventDefault === 'function') event.preventDefault(); // 允许上下文恢复与后续重挂载
                });
            }
            // 补发挂载前收到的指针，首帧就能带正确的视差/鼠标跟随角度。
            if (lastPointer && !lastPointer.leave) {
                try { instance.pushPointer(lastPointer.u, lastPointer.v, lastPointer.buttons, lastPointer.mods); } catch (e) { /* 忽略 */ }
            }
            await nextPaint();
            if (currentGeneration !== generation) return;
            let firstPoster = '';
            // Wait for actual pixels, not just an animation callback before GL draws.
            for (let attempt = 0; attempt < 120 && !firstPoster; attempt++) {
                if (currentGeneration !== generation) return;
                try { firstPoster = capturePoster(); } catch (e) { /* Retry until a rendered frame exists. */ }
                if (!firstPoster) await nextPaint();
            }
            if (!firstPoster) throw new Error('Scene did not produce a readable first frame');
            if (firstPoster) lastPoster = firstPoster;
            parent.postMessage({ type: 'scene-ready', token: token, poster: firstPoster,
                mountMs: performance.now() - startedAt }, '*');
            dismissPoster(currentGeneration);
            if (isSceneHidden()) {
                instance.pause(); // 挂载完成时若窗口已不可见则进入暂停
                scenePaused = true; // 记录暂停状态
            }
            if (!message.capture) { startRenderWatchdog(); } // 背景渲染开启心跳看门狗，防渲染循环意外停摆
            if (message.capture) {
                void captureFirstFrame(currentGeneration, message.token);
            }
        } catch (error) {
            // WebWallGL can reject before returning the instance to the caller.
            // Release it even if this load was cancelled or superseded.
            const failedInstance = instance || (error && error.instance);
            if (failedInstance) {
                if (scene === failedInstance) {
                    scene = undefined;
                    stopRenderWatchdog(); // 场景销毁且无活跃实例时停止心跳看门狗
                }
                failedInstance.destroy({ releasePkgCache: true });
            }
            if (currentGeneration !== generation) return;
            parent.postMessage({
                type: 'scene-error',
                token: token,
                message: error instanceof Error ? error.message : String(error)
            }, '*');
        }
    }

    /** 渲染链路就绪后回传一帧画面（缩略图专用的 JPEG data URL）。 */
    async function captureFirstFrame(currentGeneration, currentToken) {
        try {
            await new Promise(function(resolve) { requestAnimationFrame(resolve); });
            await new Promise(function(resolve) { requestAnimationFrame(resolve); });
            await new Promise(function(resolve) { setTimeout(resolve, 120); });
            if (currentGeneration !== generation) return;
            const canvas = host.querySelector('canvas');
            if (!canvas) throw new Error('scene canvas is unavailable');
            // 这里仅用于 Webview 首页/列表缩略图；背景不调用 captureFirstFrame，
            // 始终使用上面的原始场景画布实时渲染。
            const size = fitThumbSize(canvas.width, canvas.height);
            let dataUrl;
            if (size.width === canvas.width && size.height === canvas.height) {
                dataUrl = canvas.toDataURL('image/jpeg', 0.85);
            } else {
                const thumb = document.createElement('canvas');
                thumb.width = size.width;
                thumb.height = size.height;
                const context = thumb.getContext('2d');
                if (!context) throw new Error('thumbnail canvas is unavailable');
                context.drawImage(canvas, 0, 0, size.width, size.height);
                dataUrl = thumb.toDataURL('image/jpeg', 0.85);
            }
            if (currentGeneration !== generation) return;
            parent.postMessage({ type: 'scene-frame', token: currentToken, dataUrl: dataUrl }, '*');
        } catch (error) {
            if (currentGeneration !== generation) return;
            parent.postMessage({
                type: 'scene-frame-error',
                token: currentToken,
                message: error instanceof Error ? error.message : String(error)
            }, '*');
        }
    }

    announceReady();
})();
