import { MEDIA_HANDOFF_JS } from './mediaHandoff';
import { IMAGE_FADE_JS, PRELOAD_IMAGE_JS } from './loaderFragments';
import {
    CUSTOM_SCENE_HTML_FILE_NAME,
    RELOAD_TRIGGER_PREFIX,
    SCENE_CONFIG_END,
    SCENE_CONFIG_START,
    VIDEO_CONFIG_END,
    VIDEO_CONFIG_START,
    escapeRegExp
} from './patchCleanup';
import { SCENE_CONTINUITY_JS } from './sceneContinuity';
import { STARTUP_BACKGROUND_JS } from './startupBackground';
import { createAssetUrlResolverJs } from './workbenchUrlResolve';

interface RuntimeOptions {
    escapedDesktopUrl: string;
    webCssPath: string;
    cssFileName: string;
    workbenchJsName: string;
    relativePlaceholder: string;
    bootstrapCssFileName: string;
    perWindowBackground: boolean;
    sharedCssToken: string;
    startupFolders?: Record<string, string>;
    windows?: boolean;
}

/** Generates browser code without filesystem access or extension-host state. */
export function createWorkbenchRuntime(options: RuntimeOptions): string {
    const { escapedDesktopUrl, webCssPath, cssFileName, workbenchJsName, relativePlaceholder, bootstrapCssFileName, perWindowBackground, sharedCssToken } = options;

        const videoSetup = MEDIA_HANDOFF_JS;

        return `
        (function() {
            const runtime = {
                timers: [],
                intervals: [],
                listeners: [],
                observers: [],
                originalOpen: null,
                dispose: function() {
                    this.timers.forEach(id => clearTimeout(id));
                    this.timers = [];
                    this.intervals.forEach(id => clearInterval(id));
                    this.intervals = [];
                    this.listeners.forEach(item => {
                        try {
                            item.target.removeEventListener(item.type, item.handler, item.options);
                        } catch (e) {
                            // ignore teardown failures
                        }
                    });
                    this.listeners = [];
                    this.observers.forEach(observer => {
                        try {
                            observer.disconnect();
                        } catch (e) {
                            // ignore teardown failures
                        }
                    });
                    this.observers = [];
                    if (this.originalOpen && window.open !== this.originalOpen) {
                        window.open = this.originalOpen;
                    }
                    this.originalOpen = null;
                    // Keep the currently rendered scene alive while the dynamic
                    // loader is replaced. The new loader will reuse it when the
                    // CSS still points to the same scene, or dispose it after a
                    // genuinely different background configuration is loaded.
                    // Destroying it here causes a black frame during extension
                    // activation even though the previous background is valid.
                    const assistant = document.getElementById('wallpaper-studio-assistant');
                    if (assistant) {
                        assistant.remove();
                    }
                    const assistantStyle = document.getElementById('wallpaper-studio-assistant-style');
                    if (assistantStyle) {
                        assistantStyle.remove();
                    }
                }
            };
            window.__wallpaperStudioDynamicLoader = runtime;

            function registerTimer(id) {
                runtime.timers.push(id);
                return id;
            }

            function registerInterval(id) {
                runtime.intervals.push(id);
                return id;
            }

            function registerListener(target, type, handler, options) {
                target.addEventListener(type, handler, options);
                runtime.listeners.push({ target, type, handler, options });
            }

            function registerObserver(observer) {
                runtime.observers.push(observer);
                return observer;
            }

            const cssDesktopUrl = '${escapedDesktopUrl}';
            const relativeCssPath = '${webCssPath}';
            const cssFileName = '${cssFileName}';
            const workbenchJsName = '${workbenchJsName}';
            const relativePlaceholder = '${relativePlaceholder}';
            const perWindowEnabled = ${perWindowBackground};

            function ensureTrailingSlash(value) {
                if (!value) {
                    return '';
                }
                return value.endsWith('/') ? value : value + '/';
            }

            function getCssBaseHref(url) {
                if (!url) {
                    return '';
                }
                let clean = url;
                const hashIndex = clean.indexOf('#');
                if (hashIndex !== -1) {
                    clean = clean.substring(0, hashIndex);
                }
                const queryIndex = clean.indexOf('?');
                if (queryIndex !== -1) {
                    clean = clean.substring(0, queryIndex);
                }
                const slashIndex = clean.lastIndexOf('/');
                if (slashIndex === -1) {
                    return ensureTrailingSlash(clean);
                }
                return ensureTrailingSlash(clean.substring(0, slashIndex + 1));
            }

            function replaceRelativeTokens(value, baseHref) {
                if (!value || value.indexOf(relativePlaceholder) === -1) {
                    return value;
                }
                return value.split(relativePlaceholder).join(baseHref);
            }

            ${createAssetUrlResolverJs({
                fileNameVar: 'cssFileName',
                workbenchJsNameVar: 'workbenchJsName',
                relativePathVar: 'relativeCssPath',
                desktopUrlVar: 'cssDesktopUrl',
                resolverName: 'resolveCssUrl',
                logLabel: 'CSS'
            })}
            const cssUrl = resolveCssUrl();
            const cssBaseHref = getCssBaseHref(cssUrl);
            ${STARTUP_BACKGROUND_JS}
            const initialCssToken = resolveStartupCssToken(window, ${JSON.stringify(options.startupFolders || {})}, ${!!options.windows});

            function cssUrlForToken(token) {
                // 'shared' = 共用模式：回到不带 session 后缀的共享 CSS。
                if (!token || token === '${sharedCssToken}') return cssUrl;
                if (token === 'bootstrap') {
                    return cssUrl.replace(cssFileName, '${bootstrapCssFileName}');
                }
                const windowFile = cssFileName.replace(/\\.css$/, '.' + token + '.css');
                if (cssUrl.indexOf(cssFileName) !== -1) {
                    return cssUrl.split(cssFileName).join(windowFile);
                }
                return cssUrl;
            }

            // 从"每窗口独立"切到"共用"时，window 上可能还留着上一模式指向 per-window
            // 文件的地址，而那个文件已经不再更新了。动态脚本每次重载都按当前模式复位。
            if (!perWindowEnabled) {
                try {
                    window.__wallpaperStudioCssUrl = undefined;
                } catch (e) {
                    console.error('[WallpaperStudio] Reset css url failed:', e);
                }
            }

            function activeCssUrl() {
                if (window.__wallpaperStudioCssUrl) {
                    return window.__wallpaperStudioCssUrl;
                }
                // In per-window mode, never flash the shared CSS from another
                // window while the current session CSS is being prepared.
                return perWindowEnabled ? cssUrlForToken(initialCssToken) : cssUrl;
            }

            ${videoSetup}
            ${SCENE_CONTINUITY_JS}

            /**
             * 场景页地址。
             *
             * resources=native 必不可少：引擎默认把「贴图」按 devicePixelRatio/2 降采样
             * （见 webwallgl 的 resourceScaleFor），普通屏幕 dpr=1 时只有 0.6 倍 ——
             * 依赖大图层的场景会明显发虚。画布本身（图片输出）是原生分辨率，
             * 所以"预览清晰、背景模糊"其实是贴图被压了。
             */
            const sceneRendererUrl = (() => {
                const url = new URL('./${CUSTOM_SCENE_HTML_FILE_NAME}', import.meta.url);
                url.searchParams.set('resources', 'native');
                url.searchParams.set('runtime', 'handoff-20261120');
                return url.toString();
            })();

            function disposeScene(targetWindow, removeFrame) {
                const state = targetWindow && targetWindow.__wallpaperStudioSceneState;
                if (!state) return;
                state.generation++;
                state.pendingBytes = null;
                state.startupWrite = null;
                state.pendingRecovery = false; // 清除待执行的上下文丢失恢复标记
                if (state.recoveryTimer) { clearTimeout(state.recoveryTimer); state.recoveryTimer = null; } // 取消尚未触发的自动重挂载定时器
                if (state.fetchController) { state.fetchController.abort(); state.fetchController = null; }
                if (state.frame && state.frame.contentWindow) {
                    try {
                        state.frame.contentWindow.postMessage({ type: 'dispose', token: state.token }, '*');
                    } catch (error) {
                        console.warn('[WallpaperStudio] Scene dispose message failed:', error);
                    }
                }
                state.loading = false;
                state.ready = false;
                state.url = '';
                state.config = null;
                if (removeFrame) {
                    clearWallpaperPoster(targetWindow);
                    detachScenePointer(targetWindow, state);
                    if (state.messageHandler) {
                        targetWindow.removeEventListener('message', state.messageHandler);
                    }
                    if (state.frame) state.frame.remove();
                    targetWindow.__wallpaperStudioSceneState = undefined;
                }
            }

            /**
             * 将宿主窗口的可见性同步给场景 iframe，避免沙箱 iframe 漏收焦点事件导致永久暂停。
             *
             * @param targetWindow 目标 Electron 窗口对象
             * @returns 无
             */
            function syncSceneVisibility(targetWindow) {
                const state = targetWindow && targetWindow.__wallpaperStudioSceneState; // 读取该窗口的场景状态
                if (!state || !state.frame || !state.frame.contentWindow) return; // 无有效场景 iframe 时直接返回
                const hidden = !!(targetWindow.document && targetWindow.document.hidden); // 读取宿主窗口当前隐藏状态
                try {
                    state.frame.contentWindow.postMessage({ type: 'visibility', hidden: hidden }, '*'); // 通知场景 iframe 同步暂停/恢复
                } catch (e) { /* iframe 已卸载时忽略 */ }
                if (!hidden && state.pendingRecovery && state.config && !state.loading && !state.ready) {
                    state.pendingRecovery = false; // 消费挂起的恢复标记
                    state.token = Date.now().toString(36) + '-' + Math.random().toString(36).slice(2); // 分配新会话 token 防止旧错误回包干扰
                    loadScenePackage(targetWindow, state); // 窗口回到可见态后自动重挂载场景
                }
            }

            /**
             * 场景 iframe 自己收不到鼠标事件（它 pointer-events:none，否则会挡住 VS Code 的
             * 所有点击），所以指针由宿主窗口转交：这里把 clientX/Y 归一化成 [0,1] 后
             * postMessage 进去，由 iframe 内脚本调 WebWallGL 的 pushPointer。
             * 归一化原点在左上、Y 轴朝下，与 WebWallGL 的约定一致。
             */
            function attachScenePointer(targetWindow, state) {
                if (state.pointerHandler) return;
                const listeners = [];
                for (const type of ['mousemove', 'pointermove', 'mousedown', 'mouseup', 'pointerdown', 'pointerup']) {
                    targetWindow.addEventListener(type, pointerHandler, { passive: true });
                    listeners.push(type);
                }
                // 鼠标移出窗口不会触发 window 的 mouseleave，得挂在 documentElement 上。
                const root = targetWindow.document && targetWindow.document.documentElement;
                if (root) {
                    root.addEventListener('mouseleave', pointerHandler, { passive: true });
                    root.addEventListener('pointerleave', pointerHandler, { passive: true });
                    listeners.push('mouseleave', 'pointerleave');
                }
                targetWindow.addEventListener('blur', pointerHandler);
                listeners.push('blur');
                state.pointerHandler = pointerHandler;
                state.pointerListenerTypes = listeners;

                /** 修饰键按 WebWallGL 的约定打包：1=shift 2=ctrl 4=alt 8=meta。 */
                function modsOf(event) {
                    return (event.shiftKey ? 1 : 0) | (event.ctrlKey ? 2 : 0) |
                        (event.altKey ? 4 : 0) | (event.metaKey ? 8 : 0);
                }

                function pointerHandler(event) {
                    if (targetWindow.__wallpaperStudioSceneState !== state) return;
                    if (event.type === 'mouseleave' || event.type === 'pointerleave' || event.type === 'blur') {
                        queueScenePointer(targetWindow, state, { leave: true });
                        return;
                    }
                    if (!state.frame) return;
                    const rect = state.frame.getBoundingClientRect();
                    if (!rect.width || !rect.height) return;
                    const u = (event.clientX - rect.left) / rect.width;
                    const v = (event.clientY - rect.top) / rect.height;
                    // 不要求 ready：场景第一帧出来之前把指针位置先记下来，
                    // 这样视差/鼠标跟随类壁纸一上屏就是正确角度，不会先跳一下。
                    queueScenePointer(targetWindow, state, {
                        u: Math.min(1, Math.max(0, u)),
                        v: Math.min(1, Math.max(0, v)),
                        buttons: event.buttons || 0,
                        mods: modsOf(event)
                    });
                }
            }

            function detachScenePointer(targetWindow, state) {
                const handler = state.pointerHandler;
                if (!handler) return;
                const root = targetWindow.document && targetWindow.document.documentElement;
                for (const type of state.pointerListenerTypes || []) {
                    const target = ((type === 'mouseleave' || type === 'pointerleave') && root) ? root : targetWindow;
                    try {
                        target.removeEventListener(type, handler);
                    } catch (error) {
                        // 窗口可能已经在关闭，忽略。
                    }
                }
                state.pointerHandler = undefined;
                state.pointerListenerTypes = undefined;
                state.pointerPending = undefined;
            }

            /** 指针事件按帧合并：一次 rAF 最多往 iframe 发一条消息。 */
            function queueScenePointer(targetWindow, state, payload) {
                state.pointerPending = payload;
                if (state.pointerRafId) return;
                state.pointerRafId = targetWindow.requestAnimationFrame(function() {
                    state.pointerRafId = undefined;
                    const pending = state.pointerPending;
                    state.pointerPending = undefined;
                    const frame = state.frame;
                    if (!pending || !frame || !frame.contentWindow) return;
                    try {
                        frame.contentWindow.postMessage({ type: 'pointer', pointer: pending }, '*');
                    } catch (error) {
                        // iframe 正在销毁，忽略。
                    }                });
            }

            // Transfer only when both parallel tasks have completed. Consume the buffer
            // before posting so repeated renderer-ready messages cannot reload the scene.
            function sendScenePackage(targetWindow, state) {
                if (targetWindow.__wallpaperStudioSceneState !== state || !state.rendererReady || !state.pendingBytes || !state.config) return;
                const buffer = state.pendingBytes;
                state.pendingBytes = null;
                state.sentIdentity = wallpaperSceneIdentity(state.config);
                // postMessage 走结构化克隆：这里的内容虽然来自 JSON.parse，
                // 但仍做一次深拷贝，彻底排除被其他代码塞进的不可克隆值。
                var project = state.config.project;
                try { project = project ? JSON.parse(JSON.stringify(project)) : undefined; } catch (e) { project = undefined; }
                var properties = state.config.properties || {};
                try { properties = JSON.parse(JSON.stringify(properties)); } catch (e) { properties = {}; }
                try {
                    state.frame.contentWindow.postMessage({
                        type: 'load',
                        token: state.token,
                        bytes: buffer,
                        key: state.config.url,
                        title: state.config.title,
                        project: project,
                        properties: properties,
                        targetFps: state.config.targetFps,
                        maxFps: state.config.maxFps
                    }, '*', [buffer]);
                } catch (error) {
                    state.loading = false;
                    if (state.onError) state.onError(error);
                    notifyWallpaperRender(targetWindow, state.config, 'error', error.message);
                    console.error('[WallpaperStudio] Scene load message failed:', error);
                }
            }

            function loadScenePackage(targetWindow, state) {
                if (state.loading || !state.config) return;
                state.loading = true;
                const generation = state.generation;
                const requestedConfig = state.config;
                const startedAt = performance.now();
                const controller = new AbortController();
                state.fetchController = controller;
                // Read and transfer bytes while the iframe initializes WebGL.
                // Retain only the current package until renderer-ready.
                readWallpaperSceneBytes(targetWindow, state.config, controller.signal).then(function(buffer) {
                    if (targetWindow.__wallpaperStudioSceneState !== state || state.generation !== generation) return;
                    recordWallpaperTiming(targetWindow, 'package-fetch', performance.now() - startedAt);
                    state.fetchController = null;
                    state.startupWrite = prepareSceneStartupWrite(targetWindow, requestedConfig, buffer);
                    state.pendingBytes = buffer;
                    sendScenePackage(targetWindow, state);
                }).catch(function(error) {
                    if (targetWindow.__wallpaperStudioSceneState === state && state.generation === generation) {
                        if (requestedConfig.startupOnly && !state.config.startupOnly) {
                            state.loading = false;
                            loadScenePackage(targetWindow, state);
                            return;
                        }
                        if (state.onError) state.onError(error);
                        notifyWallpaperRender(targetWindow, state.config, 'error', error.message);
                        state.loading = false;
                        console.error('[WallpaperStudio] Scene package load failed:', error);
                    }
                });
            }

            function applyScene(targetWindow, config, onReady, onError) {
                try {
                    const doc = targetWindow && targetWindow.document;
                    if (!doc || !doc.body) return;
                    if (!config) {
                        disposeScene(targetWindow, true);
                        return;
                    }

                    let state = targetWindow.__wallpaperStudioSceneState;
                    if (!state || !state.frame || !state.frame.isConnected) {
                        const frame = doc.createElement('iframe');
                        frame.id = 'wallpaper-studio-scene';
                        frame.title = config.title || 'Wallpaper Engine scene';
                        frame.setAttribute('sandbox', 'allow-scripts');
                        frame.style.position = 'fixed';
                        frame.style.inset = '0';
                        frame.style.width = '100%';
                        frame.style.height = '100%';
                        frame.style.border = '0';
                        frame.style.overflow = 'hidden';
                        frame.style.zIndex = '2';
                        frame.style.pointerEvents = 'none';
                        state = {
                            frame: frame,
                            generation: 0,
                            url: '',
                            token: '',
                            config: null,
                            loading: false,
                            ready: false,
                            rendererReady: false,
                            messageHandler: undefined,
                            pointerHandler: undefined,
                            pointerListenerTypes: undefined,
                            pointerPending: undefined,
                            pointerRafId: undefined
                        };
                        state.messageHandler = function(event) {
                            if (event.source !== frame.contentWindow || !event.data) return;
                            const message = event.data;
                            if (message.type === 'renderer-ready') {
                                state.rendererReady = true;
                                sendScenePackage(targetWindow, state);
                                return;
                            }
                            if (message.token !== state.token) return;
                            if (message.type === 'scene-ready') {
                                if (state.onReady) state.onReady();
                                notifyWallpaperRender(targetWindow, state.config, 'ready');
                                state.loading = false;
                                state.ready = true;
                                state.recoveryAttempts = 0; // 挂载成功后重置自动恢复计数
                                state.pendingRecovery = false; // 清除待恢复标记
                                if (state.recoveryTimer) { clearTimeout(state.recoveryTimer); state.recoveryTimer = null; } // 清理残留恢复定时器
                                persistSceneStartupWrite(targetWindow, state);
                                // Poster 已不再展示，此处保留调用以清除可能残留的旧 poster 元素（兼容性）
                                clearWallpaperPoster(targetWindow);
                                // 场景首帧已就绪，淡入 iframe：从 opacity:0 过渡到目标透明度
                                (function fadeInScene() {
                                    var targetOpacity = state.config ? String(state.config.opacity) : '1';
                                    frame.style.transition = 'opacity 0.4s ease';
                                    frame.style.opacity = targetOpacity;
                                    // 过渡结束后清除 transition，避免影响后续属性更新
                                    var onEnd = function() {
                                        frame.removeEventListener('transitionend', onEnd);
                                        frame.style.transition = 'none';
                                    };
                                    frame.addEventListener('transitionend', onEnd, { once: true });
                                })();
                                recordWallpaperTiming(targetWindow, 'scene-mount', Number(message.mountMs) || 0);
                                recordWallpaperTiming(targetWindow, 'renderer-switch-ready', performance.now() - state.requestedAt);
                                frame.contentWindow.postMessage({ type: 'set-properties', properties: state.config.properties || {}, targetFps: state.config.targetFps, maxFps: state.config.maxFps }, '*');
                                syncSceneVisibility(targetWindow); // 首帧就绪后立即同步一次宿主窗口真实可见性
                            } else if (message.type === 'scene-error') {
                                const wasReady = !!state.ready; // 记录出错前场景是否已在正常运行
                                if (state.onError) state.onError(new Error(message.message));
                                notifyWallpaperRender(targetWindow, state.config, 'error', message.message);
                                state.loading = false;
                                state.ready = false;
                                state.startupWrite = null;
                                console.error('[WallpaperStudio] Scene render failed:', message.message);
                                // 运行期发生 WebGL 上下文丢失或可恢复异常时，按退避策略自动重挂载。
                                const MAX_SCENE_RECOVERY_ATTEMPTS = 3; // 单次场景会话允许的最大自动重挂载次数
                                const SCENE_RECOVERY_BASE_DELAY_MS = 1000; // 自动重挂载指数退避基础延迟（毫秒）
                                const attempts = state.recoveryAttempts || 0; // 读取已重试次数
                                if (message.recoverable && wasReady && state.config && attempts < MAX_SCENE_RECOVERY_ATTEMPTS) {
                                    state.recoveryAttempts = attempts + 1; // 递增自动恢复计数
                                    if (targetWindow.document && targetWindow.document.hidden) {
                                        state.pendingRecovery = true; // 窗口隐藏时延后到恢复可见再重挂载
                                    } else {
                                        const recoveryGeneration = state.generation; // 捕获当前代数防止误覆盖后续切换
                                        const delayMs = SCENE_RECOVERY_BASE_DELAY_MS * Math.pow(2, attempts); // 指数退避（1s / 2s / 4s）
                                        if (state.recoveryTimer) clearTimeout(state.recoveryTimer); // 清理旧定时器
                                        state.recoveryTimer = registerTimer(setTimeout(function() {
                                            state.recoveryTimer = null; // 清空定时器句柄
                                            if (targetWindow.__wallpaperStudioSceneState !== state || state.generation !== recoveryGeneration || !state.config) return; // 状态已变更时取消恢复
                                            if (targetWindow.document && targetWindow.document.hidden) { state.pendingRecovery = true; return; } // 触发时若已隐藏则转为挂起
                                            state.token = Date.now().toString(36) + '-' + Math.random().toString(36).slice(2); // 分配新 token
                                            loadScenePackage(targetWindow, state); // 重新加载并挂载场景
                                        }, delayMs));
                                    }
                                }
                            }
                        };
                        targetWindow.__wallpaperStudioSceneState = state;
                        targetWindow.addEventListener('message', state.messageHandler);
                        attachScenePointer(targetWindow, state);
                        // 场景首次加载时 iframe 以透明度 0 出现，
                        // scene-ready 后再淡入，避免预览截图 → 实时场景的割裂切换。
                        frame.style.transition = 'none';
                        frame.style.opacity = '0';
                        frame.src = sceneRendererUrl;
                        doc.body.prepend(frame);
                        // 不再展示 Poster 截图（它会造成"静态截图 → 动态场景"的瞬间跳变）
                    }

                    state.onReady = onReady;
                    state.onError = onError;
                    state.frame.title = config.title || 'Wallpaper Engine scene';
                    // 加载中保持 opacity:0，scene-ready 后由 fadeInScene() 淡入
                    if (!state.ready) {
                        state.frame.style.opacity = '0';
                    } else {
                        state.frame.style.opacity = String(config.opacity);
                    }
                    state.frame.style.filter = 'blur(' + config.blur + 'px)';
                    state.frame.style.mixBlendMode = config.blendMode;
                    if (((config.cacheKey || (state.config && state.config.cacheKey)) ? (state.config && state.config.cacheKey === config.cacheKey && JSON.stringify(state.config.project) === JSON.stringify(config.project)) : state.url === config.url) && (state.loading || state.ready)) {
                        // Host readiness must not wait for a slow/blocked IndexedDB read.
                        // Keep bytes already delivered to the renderer; replace only a pending read.
                        const takeOver = state.config.startupOnly && !config.startupOnly && state.fetchController;
                        // 记住最新配置，后续 applyToAll（窗口增删/主题切换）要用新值重建。
                        state.config = config;
                        if (takeOver) {
                            state.fetchController.abort();
                            state.generation++;
                            state.loading = false;
                            state.url = config.url;
                            loadScenePackage(targetWindow, state);
                        }
                        if (state.ready && state.frame && state.frame.contentWindow) {
                            if (state.onReady) state.onReady();
                            notifyWallpaperRender(targetWindow, config, 'ready');
                            state.frame.contentWindow.postMessage({
                                type: 'set-properties',
                                properties: config.properties || {},
                                targetFps: config.targetFps,
                                maxFps: config.maxFps
                            }, '*');
                        }
                        return;
                    }

                    // Keep the current scene until new bytes arrive.
                    // The isolated renderer covers its old frame before replacing the single GPU scene.
                    if (state.fetchController) { state.fetchController.abort(); }
                    state.generation++;
                    state.pendingBytes = null;
                    state.startupWrite = null;
                    state.loading = false;
                    state.ready = false;
                    state.requestedAt = performance.now();
                    state.url = config.url;
                    state.config = config;
                    state.token = Date.now().toString(36) + '-' + Math.random().toString(36).slice(2);
                    loadScenePackage(targetWindow, state);
                } catch (error) {
                    console.error('[WallpaperStudio] applyScene error:', error);
                }
            }

            // A6: 换图淡入淡出片段（background-image 不可过渡，用 opacity 模拟交叉淡化）
            ${IMAGE_FADE_JS}

            function applyStyle(targetWindow, css) {
                try {
                    const doc = targetWindow && targetWindow.document;
                    if (!doc || !doc.head) return;
                    let style = doc.getElementById('wallpaper-studio-style');
                    if (!style) {
                        style = doc.createElement('style');
                        style.id = 'wallpaper-studio-style';
                        doc.head.appendChild(style);
                    }
                    // A6: 换图交叉淡化（cross-fade 图片级混合，body::before 规则全程不变）
                    bgcApplyStyleWithFade(targetWindow, style, css);
                } catch (e) {
                    console.error('[WallpaperStudio] applyStyle error:', e);
                }
            }

            // Track auxiliary windows opened by VSCode (e.g. the new AgentView "Open Agents Window",
            // floating editor windows, etc.). Each auxiliary window is a separate Electron BrowserWindow
            // with its own document/body, so we must mirror the <style> and <video> into each.
            // The set lives on window so it survives dynamic-script reloads; otherwise windows
            // captured by a previous generation would stop receiving background updates.
            if (!window.__wallpaperStudioAuxWindows) {
                window.__wallpaperStudioAuxWindows = new Set();
            }
            const auxWindows = window.__wallpaperStudioAuxWindows;
            let lastCss = '';
            let lastVideoConfig = null;
            let lastSceneConfig = null;

            function isWindowAlive(w) {
                try {
                    return !!(w && !w.closed && w.document);
                } catch (e) {
                    return false;
                }
            }

            function applyToWindow(w) {
                if (!isWindowAlive(w)) return;
                try {
                    if (window.__wallpaperStudioCssUrl) {
                        w.__wallpaperStudioCssUrl = window.__wallpaperStudioCssUrl;
                    }
                } catch (e) {
                    // Auxiliary windows may not allow property writes during init.
                }
                // Early loads only use the selected folder's persisted content key, never an old port.
                if (!window.__wallpaperStudioHostReady && lastSceneConfig) {
                    applyStyle(w, lastCss);
                    clearStartupWallpaperCover(w);
                    if (lastSceneConfig.cacheKey) {
                        applyWallpaperHandoff(w, lastCss, null,
                            Object.assign({}, lastSceneConfig, { startupOnly: true, receipt: undefined }));
                    }
                    return;
                }
                applyWallpaperHandoff(w, lastCss, lastVideoConfig, lastSceneConfig);
            }

            function applyToAll() {
                applyToWindow(window);
                auxWindows.forEach(w => {
                    if (isWindowAlive(w)) {
                        applyToWindow(w);
                    } else {
                        auxWindows.delete(w);
                    }
                });
            }

            function registerAuxWindow(newWindow) {
                if (!newWindow || newWindow === window) return;
                if (auxWindows.has(newWindow)) return;
                auxWindows.add(newWindow);

                // VSCode opens auxiliary windows with about:blank then rewrites the document.
                // Apply on a short retry schedule so we catch the post-rewrite head/body.
                let attempts = 0;
                const maxAttempts = 40; // ~20s total
                const tick = () => {
                    attempts++;
                    if (!isWindowAlive(newWindow)) {
                        auxWindows.delete(newWindow);
                        return;
                    }
                    try {
                        applyToWindow(newWindow);
                    } catch (e) {
                        // ignore transient errors during window init
                    }
                    if (attempts < maxAttempts) {
                        registerTimer(setTimeout(tick, 500));
                    }
                };
                tick();

                try {
                    registerListener(newWindow, 'unload', () => {
                        auxWindows.delete(newWindow);
                    }, { once: true });
                } catch (e) {
                    // ignore
                }
            }

            // Hook window.open so we capture every auxiliary window VSCode opens.
            try {
                const originalOpen = window.open || null;
                if (originalOpen) {
                    runtime.originalOpen = originalOpen;
                    window.open = function() {
                        const result = originalOpen.apply(window, arguments);
                        try {
                            if (result && result !== window) {
                                registerAuxWindow(result);
                            }
                        } catch (e) {
                            console.error('[WallpaperStudio] window.open hook error:', e);
                        }
                        return result;
                    };
                }
            } catch (e) {
                console.error('[WallpaperStudio] window.open patch error:', e);
            }

            // A5: 图片预加载片段（换图前预热，消除首帧闪烁）
            ${PRELOAD_IMAGE_JS}

            let cssLoadInFlight = false;
            let cssReloadPending = false;
            let lastCssLoadAt = 0;
            let forceCssReload = false;

            /**
             * 配置块写盘时为了模板字符串安全会把反引号和 \${ 转义，直接 JSON.parse 会失败。
             * 这里先按原样解析，失败再用字符码还原一次，避免一次配置失败就整段失效。
             */
            function parseConfigText(text) {
                try { return JSON.parse(text); } catch (e) { /* try unescaped */ }
                var tick = String.fromCharCode(96);
                var slash = String.fromCharCode(92);
                var unescaped = text.split(slash + tick).join(tick);
                unescaped = unescaped.split(slash + '$' + '{').join('$' + '{');
                try { return JSON.parse(unescaped); } catch (e) { return null; }
            }

            function loadCss(forceFresh) {
                // 拖动滑块时会有连续的变更通知：正在读的时候不能直接丢弃，
                // 否则最后一次改动（用户实际停下的位置）可能永远不生效。
                if (cssLoadInFlight) {
                    cssReloadPending = true;
                    forceCssReload = forceCssReload || !!forceFresh;
                    return;
                }
                cssLoadInFlight = true;
                lastCssLoadAt = Date.now();
                const currentCssUrl = activeCssUrl();
                const url = forceFresh ? withCacheBust(currentCssUrl) : currentCssUrl;
                fetch(url).then(r => {
                    if (!r.ok) throw new Error('Background CSS read failed: ' + r.status);
                    return r.text();
                }).then(css => {
                    if (currentCssUrl !== activeCssUrl()) {
                        cssReloadPending = true;
                        return;
                    }
                    const resolvedCss = replaceRelativeTokens(css, getCssBaseHref(currentCssUrl) || cssBaseHref);
                    lastCss = resolvedCss;

                    const match = resolvedCss.match(new RegExp(${JSON.stringify(escapeRegExp(VIDEO_CONFIG_START) + '([\\s\\S]*?)' + escapeRegExp(VIDEO_CONFIG_END))}));
                    if (match) {
                        const config = parseConfigText(match[1]);
                        if (config && typeof config === 'object') {
                            config.url = replaceRelativeTokens(config.url, cssBaseHref);
                            lastVideoConfig = config;
                        } else {
                            console.error('[WallpaperStudio] Video config parse error');
                            lastVideoConfig = null;
                        }
                    } else {
                        lastVideoConfig = null;
                    }

                    const sceneMatch = resolvedCss.match(new RegExp(${JSON.stringify(escapeRegExp(SCENE_CONFIG_START) + '([\\s\\S]*?)' + escapeRegExp(SCENE_CONFIG_END))}));
                    if (sceneMatch) {
                        const config = parseConfigText(sceneMatch[1]);
                        if (config && typeof config === 'object') {
                            config.url = replaceRelativeTokens(config.url, cssBaseHref);
                            lastSceneConfig = config;
                        } else {
                            console.error('[WallpaperStudio] Scene config parse error');
                            lastSceneConfig = null;
                        }
                    } else {
                        lastSceneConfig = null;
                    }

                    return undefined; // Each window preloads and commits its own replacement.
                }).then(() => {
                    applyToAll();
                }).catch(e => console.error('[WallpaperStudio] Load error:', e))
                .finally(() => {
                    cssLoadInFlight = false;
                    if (cssReloadPending) {
                        cssReloadPending = false;
                        const nextForceFresh = forceCssReload;
                        forceCssReload = false;
                        loadCss(nextForceFresh);
                    }
                });
            }

            function scheduleLoadCss(reason, delay, forceFresh) {
                registerTimer(setTimeout(() => {
                    try {
                        loadCss(!!forceFresh);
                    } catch (e) {
                        console.error('[WallpaperStudio] Scheduled load error (' + reason + '):', e);
                    }
                }, delay || 0));
            }

            // Initial load
            scheduleLoadCss('initial', 0, false);

            // 1. Event Hook: Listen for status bar message
            try {
                const handleReloadTrigger = (target) => {
                        // Check text content of the mutated node
                        if (target.textContent && target.textContent.includes('${RELOAD_TRIGGER_PREFIX}')) {
                            // ':js:' means the dynamic bundle itself changed and must be
                            // re-imported; a CSS-only change just refreshes the stylesheet
                            // so the injected runtime keeps its state.
                            const triggerMatch = target.textContent.match(/${RELOAD_TRIGGER_PREFIX}:(css|js):\\d+:([0-9a-z]+)/i);
                            if (!triggerMatch || window.__wallpaperStudioLastTrigger === triggerMatch[0]) return false;
                            window.__wallpaperStudioLastTrigger = triggerMatch[0];
                            window.__wallpaperStudioHostReady = true;
                            if (triggerMatch && triggerMatch[2]) {
                                window.__wallpaperStudioCssUrl = cssUrlForToken(triggerMatch[2]);
                            }
                            const wantsJsReload = target.textContent.includes('${RELOAD_TRIGGER_PREFIX}:js:');
                            const bootstrap = window.__wallpaperStudioBootstrap;
                            if (wantsJsReload && bootstrap && typeof bootstrap.reload === 'function') {
                                bootstrap.reload();
                            } else {
                                scheduleLoadCss('statusbar', 0, true);
                            }
                            return true;
                        }
                        return false;
                };
                const observer = registerObserver(new MutationObserver((mutations) => {
                    for (const mutation of mutations) {
                        if (handleReloadTrigger(mutation.target)) return;
                    }
                }));

                const findStatusBar = () => {
                    // Try to find the status bar container
                    const statusBar = document.querySelector('.statusbar') || document.getElementById('workbench.parts.statusbar') || document.querySelector('footer');
                    if (statusBar) {
                        observer.observe(statusBar, {
                            subtree: true,
                            characterData: true,
                            childList: true
                        });
                        // The extension can publish before this observer attaches.
                        // Consume an existing trigger rather than waiting for a mutation.
                        handleReloadTrigger(statusBar);
                        console.log('[WallpaperStudio] Observer attached to:', statusBar);
                    } else {
                        // Retry if not found yet
                        registerTimer(setTimeout(findStatusBar, 100));
                    }
                };

                if (document.readyState === 'loading') {
                    registerListener(document, 'DOMContentLoaded', findStatusBar);
                } else {
                    findStatusBar();
                }
            } catch (e) {
                console.error('[WallpaperStudio] Observer error:', e);
            }

            // 2. Backup Hook: Check on window focus / visibility return
            // This ensures that if the status bar trigger is missed, the background updates when returning to the window.
            registerListener(window, 'focus', () => {
                syncSceneVisibility(window); // 窗口获焦时立即通知场景 iframe 恢复渲染
                if (Date.now() - lastCssLoadAt > 800) {
                    scheduleLoadCss('focus', 0);
                }
            });
            registerListener(document, 'visibilitychange', () => {
                syncSceneVisibility(window); // 窗口可见性变化时立即同步给场景 iframe
                if (!document.hidden && Date.now() - lastCssLoadAt > 800) {
                    scheduleLoadCss('visibility', 0);
                }
            });

            let startupPolls = 0;
            const startupPoll = registerInterval(setInterval(() => {
                if (window.__wallpaperStudioHostReady || startupPolls >= 6) {
                    clearInterval(startupPoll);
                    return;
                }
                startupPolls++;
                scheduleLoadCss('startup-poll', 0);
            }, 2000));

        })();
        `;
    }
