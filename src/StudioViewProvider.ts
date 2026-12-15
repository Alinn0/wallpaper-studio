import * as fs from 'fs';
import * as path from 'path';
import {
    WebviewView,
    WebviewViewProvider,
    WebviewViewResolveContext,
    CancellationToken,
    ExtensionContext,
    Uri,
    Webview,
    commands,
    env,
    workspace,
    window,
    Disposable
} from 'vscode';
import { PickList } from './PickList';
import { onDidChangeGlobalState } from './global';
import { getLibraryError, onDidChangeLibrary, onDidChangeLibraryStatus, resetSharedLibrary } from './sharedLibrary';
import { getPendingBackgroundSelection, onDidChangeBackgroundSelection, cancelBackgroundSelection } from './backgroundSelection';
import { backupWallpaperState, clearAllWallpaperCaches } from './cacheMaintenance';
import { onDidChangeRuntime } from './runtimeStore';
import { mutateState } from './stateMutation';
import { ensureWorkspaceRecord, resolveCurrentBlur, resolveCurrentImagePath, resolveCurrentOpacity, getPreviousImagePath, getPinnedImagePath, getWorkspaceKey } from './windowBackground';
import { expandPathVariables } from './pathUtil';
import { ensureWallpaperScenePreviewPage } from './scenePreview';
import { CACHE_ROOT } from './cachePaths';
import {
    DEFAULT_WALLPAPER_CONFIG,
    WallpaperEntry,
    WallpaperProperty,
    applyRemovedWallpapers,
    hasWallpaperConfig,
    readRemovedWallpapers,
    getWallpaperProjectProperties,
    getWallpaperProjectTitle,
    getWallpaperProjectPreview,
    getWallpaperProjectDeclaration,
    removeWallpaper,
    readWallpaperPlaylistAsync,
    rememberWallpaperPlaylist,
    forgetWallpaperPlaylist,
    getWallpaperPropertyOverrides,
    setWallpaperProperties
} from './wallpaperEngine';
import { clearWallpaperProjectCache, WALLPAPER_PLAYLIST_KEY, WALLPAPER_USER_KEY } from './wallpaperEngine';
import { readWallpaperPlaylistSelection, readWallpaperResourceDirectories } from './wallpaperEngine';
import { isWallpaperPkgPath } from './wallpaperPkg';
import {
    DEFAULT_SOURCE_MODE,
    SourceMode,
    getCandidatesForMode,
    normalizeSourceMode,
    setSourceMode,
    getLocalFiles,
    removeLocalFile
} from './sourceMode';
import {
    FOLDER_REMOVED_KEY,
    LOCALE_KEY,
    RESETTABLE_GLOBAL_STATE_KEYS,
    SOURCE_MODE_KEY,
    WALLPAPER_CONFIG_KEY,
    WALLPAPER_PROPERTIES_KEY,
    WALLPAPER_REMOVED_KEY
} from './storageKeys';
import { revealPathInSystemExplorer } from './systemReveal';
import { buildStudioWebviewHtml } from './studioWebviewHtml';
import { ThumbnailStore } from './thumbnailStore';
import { getAppConfig, onDidChangeSettings, resetSettings, saveDisplayFps } from './settingsStore';
import { ExtensionMessage, isWebviewMessage, ToastLevel, WebviewMessage } from './webviewProtocol';
import { createSceneRenderConfig } from './sceneRender';
import { resolveBlendModeValue } from './backgroundCss';
import { fileStatSignature } from './jsonFileStore';
import { isPathInsideFolder, normalizeComparablePath } from './pathComparison';
import { clearRuntimeState } from './runtimeStore';

const PUSH_DEBOUNCE_MS = 120;
/** 播放列表加载进度的合并间隔：既能看清计数在走，又不会把消息队列刷满。 */
const WALLPAPER_PROGRESS_INTERVAL_MS = 40;


/** globalState keys the webview may write directly via `setGlobalState`. */
const WEBVIEW_WRITABLE_STATE_KEYS = new Set<string>([LOCALE_KEY]);

/**
 * Vue-powered single-pane configuration webview.
 *
 * Loads the inlined Vite build at `webview-dist/index.html`, injects a CSP
 * + nonce, and brokers typed `WebviewMessage` / `ExtensionMessage` payloads
 * (see `src/webviewProtocol.ts`) between the extension host and the SPA.
 */
export class StudioViewProvider implements WebviewViewProvider {

    public static readonly viewType = 'wallpaperStudio.studio';

    private view?: WebviewView;
    private disposables: Disposable[] = [];
    /** Nonce baked into the current webview HTML; the scene preview frame needs it too. */
    private webviewNonce = '';
    /** Set of allowed local-resource root directories (fs paths). */
    private allowedRoots = new Set<string>();
    private pushTimer?: ReturnType<typeof setTimeout>;
    /** Folder listing cache keyed by folder path + mtime; avoids readdir on every push. */
    private folderCache?: { folder: string; mtimeMs: number; names: string[] };
    private wallpaperConfigPath = DEFAULT_WALLPAPER_CONFIG;
    private sourceMode: 'file' | 'folder' | 'wallpaper' = 'file';
    private wallpaperEntries: WallpaperEntry[] = [];
    /** 上次读取的壁纸引擎用户节点；变了就说明换了账号，必须整份重读。 */
    private wallpaperUser = '';
    private wallpaperPlaylistNames: string[] = [];
    private wallpaperPlaylistName = '';
    /** 壁纸播放列表为空的提示文案（仅 wallpaper 模式推送）。 */
    private wallpaperNotice = '';
    /** 已经弹过的提示文案，避免每次 pushState 都重复弹 toast。 */
    private notifiedWallpaperNotice = '';
    /** 播放列表已触发读取但尚未完成时的进度。 */
    private wallpaperLoading = false;
    private wallpaperLoaded = 0;
    private wallpaperTotal = 0;
    /** 是否已经有过一次「读完了」的播放列表结果（首次加载期间必须一直显示加载态）。 */
    private wallpaperLoadedOnce = false;
    /** 进度消息按帧合并用的定时器。 */
    private wallpaperProgressTimer?: ReturnType<typeof setTimeout>;
    /** 合并面板恢复和列表打开时对同一份播放列表的并发读取。 */
    private wallpaperSyncPromise?: Promise<void>;
    private wallpaperSyncKey = '';
    /** 已完成的读取结果；文件签名、用户或移除名单变化时自动失效。 */
    private wallpaperCompletedKey = '';
    /** 已完成读取的基础键（不含移除名单）；仅移除名单变化时可直接在内存中刷新 active。 */
    private wallpaperBaseCompletedKey = '';
    private wallpaperSyncGeneration = 0;
    private sourceModeGeneration = 0;
    /** Last client edit revision acknowledged by the host, echoed back on state snapshots. */
    private lastAckRevision = 0;
    /** 图库页按需加载；首页首屏不发送大量列表数据。 */
    private galleryRequested = false;
    /** 上次推送给面板的背景路径，用来判断"是否换壁纸了"，从而跳过防抖立刻推送。 */
    private lastPushedImagePath = '';
    /** 缩略图持久化（跨 VS Code 重启复用，避免重新渲染首帧）。 */
    private readonly thumbnails: ThumbnailStore;
    /** 面板上报的缩略图写入合并成一次落盘，避免拖动时反复写文件。 */
    private thumbnailWriteTimer?: ReturnType<typeof setTimeout>;
    private readonly pendingThumbnails = new Map<string, string>();
    private resetting = false;
    private rootsUpdatePending = false;

    constructor(private readonly ctx: ExtensionContext) {
        this.thumbnails = new ThumbnailStore(CACHE_ROOT);
        this.ctx.subscriptions?.push(onDidChangeBackgroundSelection(() => this.pushState(false)));
        this.ctx.subscriptions?.push(onDidChangeRuntime(() => this.pushState(false)));
        this.ctx.subscriptions?.push(onDidChangeLibraryStatus(() => this.pushState(false)));
        this.wallpaperConfigPath = this.ctx.globalState.get<string>(
            'wallpaperStudioWallpaperConfig',
            DEFAULT_WALLPAPER_CONFIG
        );
        // 默认使用 Wallpaper Engine 播放列表；用户切到其他模式后才记住其他值。
        this.sourceMode = this.ctx.globalState.get<'file' | 'folder' | 'wallpaper'>(
            SOURCE_MODE_KEY,
            'wallpaper'
        );
        // Listen even before the panel opens so shared properties affect live backgrounds.
        this.ctx.subscriptions?.push(onDidChangeLibrary(keys => {
            void this.refreshSharedLibrary(keys).catch(error =>
                console.warn('[WallpaperStudio] Shared library refresh failed:', error));
        }));
    }

    /**
     * 启动时把面板需要的状态预先准备好。
     *
     * VS Code 的视图只有在用户点开时才 `resolveWebviewView`，所以真正的 HTML 与
     * JS 只能那时加载。这里只预热缩略图索引，不含图片数据。
     * 播放列表在首次进入列表页时按需读取，完成后按配置签名复用。
     */
    public async prewarm(): Promise<void> {
        try {
            this.thumbnails.warm();
            // Gallery data is loaded when the gallery tab is requested. Keep
            // extension activation focused on restoring the live background.
        } catch (error) {
            console.warn('[WallpaperStudio] Prewarm skipped:', error);
        }
    }

    private async refreshSharedLibrary(keys: string[]): Promise<void> {
        if (this.resetting) { return; }
        const gs = this.ctx.globalState;
        const previousMode = this.sourceMode;
        this.sourceMode = normalizeSourceMode(gs.get(SOURCE_MODE_KEY));
        if (this.sourceMode !== previousMode) { this.sourceModeGeneration++; }
        this.wallpaperConfigPath = gs.get(WALLPAPER_CONFIG_KEY, DEFAULT_WALLPAPER_CONFIG);
        const propertiesOnly = keys.every(key => key === WALLPAPER_PROPERTIES_KEY); // 是否仅有壁纸属性覆盖变更
        const removedOrPropertiesOnly = keys.every(key => key === WALLPAPER_REMOVED_KEY || key === WALLPAPER_PROPERTIES_KEY); // 是否仅涉及移除名单或属性变更
        const discoveringUser = keys.length === 1 && keys[0] === WALLPAPER_USER_KEY
            && this.wallpaperSyncPromise && this.wallpaperUser === gs.get<string>(WALLPAPER_USER_KEY, '');
        const updatedRemovedInMemory = keys.includes(WALLPAPER_REMOVED_KEY)
            && this.applyRemovedWallpapersInMemory(); // 仅移除名单变化且配置未变时直接就地刷新 active 状态
        const skipPlaylistSync = propertiesOnly || (removedOrPropertiesOnly && updatedRemovedInMemory); // 内存快路径已覆盖或仅属性变更时跳过整表同步
        if (!skipPlaylistSync && !discoveringUser && this.galleryRequested && this.sourceMode === 'wallpaper') {
            await this.syncWallpaperPlaylist(); // 配置变化或内存快路径未命中时回退同步
        }
        if (keys.includes(WALLPAPER_PROPERTIES_KEY)) {
            const current = resolveCurrentImagePath(getAppConfig().get<string>('imagePath') || '');
            if (current) { this.scheduleWallpaperPropertyApply(current); }
        }
        this.pushState(!propertiesOnly);
    }

    public resolveWebviewView(
        view: WebviewView,
        _context: WebviewViewResolveContext,
        _token: CancellationToken
    ): void {
        this.view = view;
        this.lastAckRevision = 0;
        this.sourceMode = normalizeSourceMode(this.ctx.globalState.get(SOURCE_MODE_KEY));
        this.wallpaperConfigPath = this.ctx.globalState.get<string>(WALLPAPER_CONFIG_KEY, DEFAULT_WALLPAPER_CONFIG);
        this.seedAllowedRoots();
        view.webview.options = {
            enableScripts: true,
            localResourceRoots: this.computeRootUris()
        };
        view.webview.html = this.getHtml(view.webview);

        // 首页只同步当前设置；列表由 loadGallery 按需读取。
        this.pushState();
        void this.pushThumbnails();

        view.webview.onDidReceiveMessage((msg: unknown) => {
            void this.handleMessage(msg).catch(error => {
                this.toast(error instanceof Error ? error.message : String(error), 'error');
                this.pushState();
            });
        }, undefined, this.disposables);


        // Push state on config / globalState changes

        
        // 配置/globalState 的变化往往是成串的（拖滑块、自动换图 tick），合并成一次推送。
        this.disposables.push(onDidChangeSettings(changed => {
            if (changed.length && changed.every(key => key === 'opacity' || key === 'blur')) { this.pushAppearanceState(); }
            else { this.schedulePush(); }
        }));
        this.disposables.push(onDidChangeGlobalState.event(() => this.schedulePush()));

        view.onDidDispose(() => {
            if (this.pushTimer) { clearTimeout(this.pushTimer); this.pushTimer = undefined; }
            this.disposables.forEach(d => d.dispose());
            this.disposables = [];
            this.view = undefined;
        });
    }

    private schedulePush(): void {
        if (!this.view) { return; }
        if (this.pushTimer) { clearTimeout(this.pushTimer); this.pushTimer = undefined; }
        // 换壁纸（手动点列表、随机、自动轮播）必须立刻刷新首页预览与配置面板，
        // 否则用户会看到「背景已经变了但界面还是上一张」。其余变化（拖滑块等）
        // 仍然合并，避免高频推送。
        const current = resolveCurrentImagePath(
            getAppConfig().get<string>('imagePath') || ''
        );
        if (current !== this.lastPushedImagePath) {
            this.pushState();
            return;
        }
        this.pushTimer = setTimeout(() => {
            this.pushTimer = undefined;
            this.pushState();
        }, PUSH_DEBOUNCE_MS);
    }

    /** List folder media, reusing the previous listing while the directory mtime is unchanged. */
    private listFolder(folder: string): string[] {
        const mtimeMs = fs.statSync(folder).mtimeMs;
        const c = this.folderCache;
        if (c && c.folder === folder && c.mtimeMs === mtimeMs) {
            return c.names;
        }
        const names = PickList.listFolderImages(folder);
        this.folderCache = { folder, mtimeMs, names };
        return names;
    }

    private postMessage(message: ExtensionMessage, target: WebviewView | undefined = this.view): void {
        if (!target) { return; }
        void target.webview.postMessage(message);
    }

    /** Re-send appearance-only state; avoids resending gallery arrays during slider drags. */
    private pushAppearanceState(): void {
        if (!this.view) { return; }
        const cfg = getAppConfig();
        this.postMessage({
            type: 'state',
            ackRevision: this.lastAckRevision || undefined,
            data: {
                config: {
                    opacity: resolveCurrentOpacity(cfg.get('opacity') ?? 0),
                    blur: resolveCurrentBlur(cfg.get('blur') ?? 0)
                }
            }
        });
    }

    public pushState(includeGallery = true): void {
        if (!this.view) { return; }
        if (this.pushTimer) { clearTimeout(this.pushTimer); this.pushTimer = undefined; }
        const cfg = getAppConfig();
        const gs = this.ctx.globalState;

        const pendingPath = getPendingBackgroundSelection(getWorkspaceKey());
        const imagePath = pendingPath ?? resolveCurrentImagePath(cfg.get<string>('imagePath') || '');
        this.lastPushedImagePath = imagePath;
        const imagePathDisplay = this.toWebviewUri(imagePath);
        const mode = this.currentSourceMode();
        const wallpaperMode = mode === 'wallpaper' && hasWallpaperConfig(this.wallpaperConfigPath);
        // Home can open before the gallery is requested. Read the current project's
        // cached title independently, then use a normalized playlist match as fallback.
        const imagePathLabel = wallpaperMode && imagePath
            ? (getWallpaperProjectTitle(imagePath)
                || this.wallpaperEntries.find(entry => normalizeComparablePath(entry.path) === normalizeComparablePath(imagePath))?.title
                || this.basename(imagePath))
            : '';
        // 当前背景的完整 Wallpaper Engine 配置项：三种来源共用同一份解析结果，
        // 不再依赖首页去列表里按路径反查（路径归一化不一致时会查不到）。
        const imagePropertyOverrides = imagePath ? getWallpaperPropertyOverrides(gs, imagePath) : {}; // 提前读取一次覆盖表，避免在 map 内逐属性重复 stat/深拷贝
        const imageProperties = this.withViewProperties(
            getWallpaperProjectProperties(imagePath).map(property => ({
                ...property,
                value: imagePropertyOverrides[property.key] ?? property.value
            })),
            imagePath
        );
        const imageProject = getWallpaperProjectDeclaration(imagePath);
        const localFiles = includeGallery && this.galleryRequested ? getLocalFiles().map(p => {
            const overrides = getWallpaperPropertyOverrides(gs, p); // 每个本地文件仅读取一次属性覆盖表
            return {
                path: p,
                display: this.toWebviewUri(p),
                name: this.basename(p),
                properties: getWallpaperProjectProperties(p).map(property => ({
                    ...property,
                    value: overrides[property.key] ?? property.value
                }))
            };
        }) : [];

        const folder = expandPathVariables(cfg.get<string>('randomImageFolder') || '');
        const removedFolderImages = new Set(gs.get<string[]>(FOLDER_REMOVED_KEY, []) || []);
        let folderImages: { path: string; display: string; name: string }[] = [];
        let folderImagesTotal = 0;
        try {
            if (includeGallery && this.galleryRequested && mode === 'folder' && folder && fs.existsSync(folder) && fs.statSync(folder).isDirectory()) {
                const names = this.listFolder(folder);
                folderImagesTotal = names.length;
                folderImages = names.slice(0, 2000).map(name => {
                    const full = path.join(folder, name);
                    return {
                        path: full,
                        display: this.toWebviewUri(full),
                        name,
                        // 目录里可能有上千个文件：这里不再逐个解析 project.json。
                        // 当前壁纸的完整配置由 `config.imageProperties` 单独推送，
                        // 每次换壁纸都同步 2000 个项目的属性会明显卡顿。
                        properties: []
                    };
                }).filter(item => !removedFolderImages.has(item.path));
            }

        } catch {
            folderImages = [];
            folderImagesTotal = 0;
        }

        let brandLogo = '';
        try {
            const logoUri = Uri.joinPath(this.ctx.extensionUri, 'resources', 'wallpaper-studio.png');
            brandLogo = this.view.webview.asWebviewUri(logoUri).toString();
        } catch { brandLogo = ''; }
        const pkg = (this.ctx.extension && (this.ctx.extension as any).packageJSON) || {};
        const brandName: string = pkg.displayName || pkg.name || 'wallpaper-studio';

        const message: Extract<ExtensionMessage, { type: 'state' }> = {
            type: 'state',
            ackRevision: this.lastAckRevision || undefined,
            data: {
                // 默认中文：用户在面板里切换过语言才用其选择。
                locale: (gs.get<string>(LOCALE_KEY) as 'en' | 'zh' | undefined) ?? 'zh',
                brandLogo,
                brandName,
                config: {
                    // 透明度/模糊度按窗口+工作区独立存储，推送当前窗口实际生效的值，
                    // 不同工作区窗口的 webview 会显示各自不同的数值。
                    opacity: resolveCurrentOpacity(cfg.get('opacity') ?? 0),
                    blur: resolveCurrentBlur(cfg.get('blur') ?? 0),
                    imagePath,
                    imageLoading: pendingPath !== undefined,
                    imagePathDisplay,
                    imagePathLabel,
                    imageProjectPreview: wallpaperMode && imagePath ? this.toWebviewUri(getWallpaperProjectPreview(imagePath)) : '',
                    pinnedImagePath: getPinnedImagePath(),
                    imageProperties,
                    imageProject,
                    sceneRender: imagePath && isWallpaperPkgPath(imagePath)
                        ? createSceneRenderConfig({
                            url: imagePathDisplay,
                            title: imagePathLabel || this.basename(imagePath),
                            project: imageProject,
                            properties: Object.fromEntries(imageProperties.map(property => [property.key, property.value])),
                            opacity: resolveCurrentOpacity(cfg.get('opacity') ?? 0),
                            blur: resolveCurrentBlur(cfg.get('blur') ?? 0),
                            blendMode: resolveBlendModeValue(cfg.get('blendModel') ?? 'auto')
                        })
                        : undefined,
                    autoStatus: cfg.get('autoStatus') ?? false,
                    autoInterval: cfg.get('autoInterval') ?? 0,
                    targetFps: cfg.get('targetFps') ?? 60,
                    maxFps: cfg.get('maxFps') ?? 0,
                    sizeModel: cfg.get('sizeModel') ?? 'cover',
                    blendModel: cfg.get('blendModel') ?? 'auto',
                    randomImageFolder: cfg.get('randomImageFolder') ?? '',
                    perWindowBackground: cfg.get('perWindowBackground') ?? true
                },
                state: {
                    libraryError: getLibraryError(),
                    sourceMode: mode,
                    localFiles,
                    folderImages,
                    folderImagesTotal,
                    wallpaperConfigEnabled: wallpaperMode,
                    wallpaperConfigPath: this.wallpaperConfigPath,
                    wallpaperPlaylistNames: this.wallpaperPlaylistNames,
                    wallpaperPlaylistName: this.wallpaperPlaylistName,
                    // 播放列表为空的原因（只在 wallpaper 模式有意义）。
                    wallpaperNotice: wallpaperMode ? this.wallpaperNotice : '',
                    // 首次加载还没出结果时也必须算加载中：否则解析开始前那几帧会推
                    // 一条「loading=false + 空列表」的状态，面板闪一下「没有壁纸」。
                    wallpaperLoading: this.wallpaperLoading
                        || (!this.wallpaperLoadedOnce && this.currentSourceMode() === 'wallpaper'),
                    // 面板据此区分「还没读过」和「读到了但真的没有壁纸」，
                    // 首次读盘期间一律显示加载态，不会闪一下「没有壁纸」。
                    wallpaperLoadedOnce: this.wallpaperLoadedOnce,
                    wallpaperLoaded: this.wallpaperLoaded,
                    wallpaperTotal: this.wallpaperTotal,
                    // 首页不需要完整播放列表。只在用户打开图库后构造 URI、属性和媒体信息，
                    // 避免首屏把几百个项目交给 Webview 的 Vue 响应式系统。
                    wallpaperPlaylist: includeGallery && this.galleryRequested ? this.wallpaperEntries.map(entry => {
                        const overrides = entry.properties.length ? getWallpaperPropertyOverrides(gs, entry.path) : {}; // 有属性时才读取覆盖表且每项仅读一次
                        return {
                            ...entry,
                            preview: entry.preview ? this.toWebviewUri(entry.preview) : '',
                            mediaSource: this.toWebviewUri(entry.path),
                            sceneSource: entry.sceneSource ? this.toWebviewUri(entry.sceneSource) : '',
                            properties: entry.properties.map(property => ({
                                ...property,
                                value: overrides[property.key] ?? property.value
                            }))
                        };
                    }) : []
                }
            }
        };
        if (!includeGallery && message.data.state) {
            delete message.data.state.localFiles;
            delete message.data.state.folderImages;
            delete message.data.state.folderImagesTotal;
            delete message.data.state.wallpaperPlaylist;
        }
        this.postMessage(message);
    }

    /**
     * 推送播放列表加载进度。
     *
     * 必须是**节流**而不是防抖：解析循环每一项都会调用一次，如果每次都把待发的
     * 定时器清掉重排，连续调用永远等不到那 40ms，面板就会一直停在 0/总数，
     * 直到结束时才突然跳到总数。
     */
    private pushWallpaperLoadingProgress(force = false): void {
        if (!this.view) { return; }
        const post = () => {
            this.wallpaperProgressTimer = undefined;
            this.postMessage({
                type: 'wallpaper-loading',
                loading: this.wallpaperLoading,
                loaded: this.wallpaperLoaded,
                total: this.wallpaperTotal
            });
        };
        if (force) {
            if (this.wallpaperProgressTimer) {
                clearTimeout(this.wallpaperProgressTimer);
                this.wallpaperProgressTimer = undefined;
            }
            post();
            return;
        }
        // 已有待发的定时器就不要动它：等它到点把最新的计数发出去。
        if (this.wallpaperProgressTimer) { return; }
        this.wallpaperProgressTimer = setTimeout(post, WALLPAPER_PROGRESS_INTERVAL_MS);
    }

    /** 把扩展侧保存的缩略图推给面板（面板重新打开时直接复用，不重新渲染）。 */
    private async pushThumbnails(): Promise<void> {
        if (!this.view) { return; }
        const view = this.view;
        try {
            const source = this.toWebviewUri(getPendingBackgroundSelection(getWorkspaceKey()) ?? resolveCurrentImagePath());
            const data = await this.thumbnails.snapshot(source ? ['image:', 'video:', 'scene:'].map(prefix => prefix + source) : []);
            if (this.view !== view) { return; }
            this.postMessage({ type: 'thumbnails', data }, view);
        } catch (error) {
            console.warn('[WallpaperStudio] Failed to push thumbnails:', error);
            if (this.view === view) { this.postMessage({ type: 'thumbnails', data: {} }, view); }
        }
    }

    /** 合并写入：面板滚动/批量渲染时会连续上报很多张。 */
    private queueThumbnailWrite(key: string, value: string): void {
        if (this.resetting) { return; }
        this.pendingThumbnails.set(key, value);
        if (this.thumbnailWriteTimer) { return; }
        this.thumbnailWriteTimer = setTimeout(() => {
            this.thumbnailWriteTimer = undefined;
            const batch = Array.from(this.pendingThumbnails);
            this.pendingThumbnails.clear();
            void this.thumbnails.setMany(batch).catch(error =>
                console.warn('[WallpaperStudio] Thumbnail batch failed:', error));
        }, 100);
    }

    private async revealInExplorer(target: string): Promise<void> {
        const errorMessage = await revealPathInSystemExplorer(target, {
            openPath: filePath => env.openExternal(Uri.file(filePath)),
            toFileUri: filePath => Uri.file(filePath).toString()
        });
        if (errorMessage) { this.toast(errorMessage, 'error'); }
    }

    /**
     * 补齐「视角」相关的属性项。
     *
     * 视角值按**壁纸路径**保存在共享 library.json 的覆盖表里，读取时必须出现在
     * `imageProperties` 里才能被面板识别。没有 `project.json` 的壁纸（视频、图片、
     * 目录媒体）属性列表是空的 —— 那些壁纸调整过视角后，值虽然存下来了，
     * 却因为这里不返回而读不回来，表现为"换了壁纸再换回来，视角丢了"。
     *
     * 所以无论项目有没有属性声明，都把这两个视角项补上（值优先取已保存的覆盖值）。
     */
    private withViewProperties(
        properties: WallpaperProperty[],
        wallpaperPath: string
    ): WallpaperProperty[] {
        if (!wallpaperPath) { return properties; }
        const overrides = getWallpaperPropertyOverrides(this.ctx.globalState, wallpaperPath);
        const result = properties.slice();
        const addIfMissing = (key: string, text: string, fallback: number) => {
            if (result.some(property => property.key === key)) { return; }
            const value = Number(overrides[key]);
            result.push({
                key,
                type: 'slider',
                text,
                value: Number.isFinite(value) ? value : fallback,
                min: 0,
                max: 200,
                step: 1
            });
        };
        // 视角项排在最后，避免插到项目自己的分组之间。
        addIfMissing('wallpaperstudio_pan_x', '水平视角 X', 100);
        addIfMissing('wallpaperstudio_pan_y', '垂直视角 Y', 100);
        return result;
    }

    private normalizePath(value: string): string {
        return normalizeComparablePath(value);
    }

    /** Programmatic navigation hook for `view/title` menu commands. */
    public navigate(tab: 'home' | 'local' | 'advanced'): void {
        this.postMessage({ type: 'navigate', tab });
    }

    /** Refresh the current Studio data without switching to the legacy gallery view. */
    public async refresh(): Promise<void> {
        this.folderCache = undefined;
        await this.syncWallpaperPlaylist(true);
        this.pushState();
    }

    /**
     * 指定模式下的候选壁纸。
     *
     * 直接复用 `sourceMode.getCandidatesForMode()` —— 随机、上一张、模式切换
     * 全部走同一份实现，避免"面板一套、PickList 另一套"导致跨模式串数据。
     */
    private getModeCandidates(mode: SourceMode): string[] {
        return getCandidatesForMode(normalizeSourceMode(mode));
    }

    private async applyConfigSetting(key: string, value: unknown): Promise<void> {
        await commands.executeCommand('wallpaperStudio.setConfig', `wallpaperStudio.${key}`, value);
    }

    private async runBackgroundAction(action: number, targetPath?: string): Promise<void> {
        await commands.executeCommand('wallpaperStudio.runAction', action, targetPath);
    }

    private async handleMessage(value: unknown): Promise<void> {
        if (!isWebviewMessage(value)) { return; }
        const msg: WebviewMessage = value;
        if (this.resetting && msg.type !== 'ready') { this.toast('正在重置，请稍后再操作', 'warning'); return; }
        switch (msg.type) {
            case 'ready':
                this.pushState();
                if (this.galleryRequested && this.sourceMode === 'wallpaper') {
                    await this.syncWallpaperPlaylist();
                    this.pushState();
                    this.notifyWallpaperNotice();
                }
                void this.pushThumbnails();
                return;

            case 'refresh':
                await this.refresh();
                return;

            case 'loadGallery':
                this.galleryRequested = true;
                if (this.sourceMode === 'wallpaper') { await this.syncWallpaperPlaylist(); }
                this.pushState();
                return;

            case 'setSourceMode': {
                const mode = normalizeSourceMode(msg.mode);
                const generation = this.sourceModeGeneration = (this.sourceModeGeneration || 0) + 1;
                const isCurrent = () => generation === this.sourceModeGeneration && this.currentSourceMode() === mode;
                cancelBackgroundSelection();
                this.sourceMode = mode;
                // 所有窗口读取同一份来源模式。
                await setSourceMode(mode, isCurrent);
                if (!isCurrent()) { return; }
                this.pushState();
                if (mode === 'wallpaper') {
                    await this.syncWallpaperPlaylist();
                    if (!isCurrent()) { return; }
                    // 播放列表空/找不到用户时明确提示，不要停在"什么都没有"。
                    this.notifyWallpaperNotice();
                }
                // 切模式后只使用新模式自己的候选；没有候选时必须清空旧模式背景，
                // 避免首页继续显示上一模式的路径和预览。
                const candidates = this.getModeCandidates(mode);
                if (candidates.length) {
                    const selected = candidates[Math.floor(Math.random() * candidates.length)];
                    await PickList.applyBackgroundPath(selected, { isCurrent });
                } else {
                    await PickList.applyBackgroundPath('', { isCurrent });
                }
                this.pushState();
                return;
            }

            case 'readThumbnails': {
                const view = this.view;
                if (!view) { return; }
                const keys = msg.keys.filter(key => key.length <= 10000).slice(0, 64);
                try {
                    const data = await this.thumbnails.snapshot(keys);
                    if (this.view === view) { this.postMessage({ type: 'thumbnailLookup', requestId: msg.requestId, data }, view); }
                } catch (error) {
                    console.warn('[WallpaperStudio] Thumbnail lookup failed:', error);
                    if (this.view === view) { this.postMessage({ type: 'thumbnailLookup', requestId: msg.requestId, data: {} }, view); }
                }
                return;
            }

            case 'runAction':
                await this.runBackgroundAction(msg.action, msg.path);
                this.pushState();
                return;

            case 'saveDisplayFps':
                if (await saveDisplayFps(msg.maxFps, msg.overwrite)) { PickList.needAutoUpdate(getAppConfig()); }
                this.pushState();
                return;

            case 'setConfig':
                await this.applyConfigSetting(msg.key, msg.value);
                if (typeof msg.revision === 'number') {
                    this.lastAckRevision = Math.max(this.lastAckRevision, msg.revision);
                }
                if (msg.key === 'opacity' || msg.key === 'blur') { this.pushAppearanceState(); }
                else { this.pushState(); }
                return;

            case 'setGlobalState':
                if (WEBVIEW_WRITABLE_STATE_KEYS.has(msg.key)) {
                    await this.ctx.globalState.update(msg.key, msg.value);
                    onDidChangeGlobalState.fire();
                }
                return;

            case 'selectWallpaperConfig': {
                const selected = await window.showOpenDialog({
                    canSelectFiles: true,
                    canSelectFolders: false,
                    canSelectMany: false,
                    openLabel: 'Select Wallpaper Engine config.json',
                    filters: { 'Wallpaper Engine configuration': ['json'] }
                });
                const filePath = selected?.[0]?.fsPath;
                if (!filePath) { return; }
                this.wallpaperConfigPath = filePath;
                this.sourceMode = 'wallpaper';
                // 换了 config.json 就可能换了账号，用户缓存必须作废。
                this.wallpaperUser = '';
                await this.ctx.globalState.update(WALLPAPER_CONFIG_KEY, filePath);
                await this.ctx.globalState.update(SOURCE_MODE_KEY, 'wallpaper');
                await this.ctx.globalState.update(WALLPAPER_REMOVED_KEY, []);
                await getAppConfig().update('randomImageFolder', '', true);
                await this.syncWallpaperPlaylist();
                this.pushState();
                return;
            }

            case 'selectWallpaperPlaylist': {
                if (this.sourceMode !== 'wallpaper' || !this.wallpaperPlaylistNames.includes(msg.name)) { return; }
                await this.ctx.globalState.update(WALLPAPER_PLAYLIST_KEY, msg.name);
                await this.syncWallpaperPlaylist();
                this.pushState();
                return;
            }

            case 'restoreRemovedWallpapers': {
                await this.restoreRemovedWallpapers(); // 恢复在当前列表中通过垃圾桶排除的壁纸
                return; // 恢复完成后结束消息处理
            }

            case 'randomWallpaper':
                await PickList.randomUpdateBackground();
                this.pushState();
                return;

            case 'previousWallpaper': {
                const next = getPreviousImagePath();
                const current = resolveCurrentImagePath();
                const pool = this.getModeCandidates(this.currentSourceMode());
                if (!next || this.normalizePath(next) === this.normalizePath(current)
                    || !fs.existsSync(next) || !pool.some(item => this.normalizePath(item) === this.normalizePath(next))) {
                    this.toast('当前模式没有可恢复的上一张壁纸', 'warning');
                    return;
                }
                await this.applyConfigSetting('imagePath', next);
                this.pushState();
                return;
            }

            case 'setWallpaperPinned':
                if (msg.path) {
                    await PickList.setWallpaperPinned(msg.path, msg.pinned);
                    this.pushState(false);
                }
                return;

            case 'useWallpaper':
                await this.applyConfigSetting('imagePath', msg.path);
                this.pushState();
                return;

            case 'removeWallpaper':
                await this.handleMessage({ type: 'removePlaylistItem', path: msg.path, mode: 'wallpaper' });
                return;

            case 'removePlaylistItem': {
                const target = msg.path;
                const key = this.normalizePath(target);
                // 仅移除对应来源的成员资格，不修改原始壁纸文件或 Wallpaper Engine 配置文件。
                if (msg.mode === 'wallpaper') {
                    await removeWallpaper(this.ctx.globalState, target); // 将壁纸路径记录到插件的排除列表
                    if (!this.applyRemovedWallpapersInMemory() && this.galleryRequested) {
                        await this.syncWallpaperPlaylist(); // 内存快路径未命中且图库已打开时回退同步（例如配置在外部刚改过）
                    }
                } else if (msg.mode === 'folder') {
                    await mutateState(this.ctx.globalState, FOLDER_REMOVED_KEY, [] as string[], removed =>
                        removed.some(item => this.normalizePath(item) === key) ? removed : [...removed, target]);
                    this.folderCache = undefined;
                }
                if (msg.mode === 'file') { await removeLocalFile(target); }
                const pinned = getPinnedImagePath(); // 读取当前固定壁纸路径
                if (pinned && this.normalizePath(pinned) === key) {
                    await PickList.setWallpaperPinned(target, false); // 被排除的壁纸若处于固定状态则同步取消固定
                }
                // 移除的正好是当前壁纸：自动切到同模式下仍可用的一张，
                // 避免界面显示"一个已经不在列表里"的壁纸。
                const current = resolveCurrentImagePath(
                    getAppConfig().get<string>('imagePath') || ''
                );
                if (current && this.normalizePath(current) === key) {
                    const next = this.getModeCandidates(this.currentSourceMode())[0] || '';
                    await this.applyConfigSetting('imagePath', next);
                }
                this.pushState();
                return;
            }

            case 'cacheThumbnail':
                this.queueThumbnailWrite(msg.key, msg.value);
                return;

            case 'revealInExplorer':
                if (msg.path) {
                    await this.revealInExplorer(msg.path);
                }
                return;

            case 'setWallpaperProperty':
                await this.handleMessage({ type: 'setWallpaperProperties', path: msg.path, properties: { [msg.key]: msg.value }, revision: msg.revision });
                return;

            case 'setWallpaperProperties':
                await setWallpaperProperties(this.ctx.globalState, msg.path, msg.properties);
                if (typeof msg.revision === 'number') {
                    this.lastAckRevision = Math.max(this.lastAckRevision, msg.revision);
                }
                this.scheduleWallpaperPropertyApply(msg.path);
                return;

            case 'resetAll':
                await this.resetAllState();
                return;

            case 'openExternal':
                await env.openExternal(Uri.parse(msg.url));
                return;

            case 'scenePreviewPage':
                await this.sendScenePreviewPage();
                return;
        }
    }

    private wallpaperPropertyApplyTimer?: ReturnType<typeof setTimeout>;
    /** 正在应用的属性写入（避免并发重装背景）。 */
    private wallpaperPropertyApplying = false;
    /** 应用期间又来了新值，结束后需要再跑一轮。 */
    private wallpaperPropertyDirty = false;
    private wallpaperPropertyPath = '';

    /**
     * 调整壁纸用户配置 / XY 视角后立刻生效。
     *
     * 连续拖动滑块时消息会很密集，这里做三件事：
     *  1. 60ms 合并，只保留最后一次的完整覆盖值；
     *  2. 只有当前背景就是该壁纸时才应用；
     *  3. 串行执行 —— 场景包走「只改 CSS 里的属性块」的快速通道，绝不重装背景，
     *     因此不会出现并发写锁与 `_updateSeq` 让上一次结果作废而报失败。
     */
    private scheduleWallpaperPropertyApply(wallpaperPath: string): void {
        this.wallpaperPropertyPath = wallpaperPath;
        if (this.wallpaperPropertyApplyTimer) { clearTimeout(this.wallpaperPropertyApplyTimer); }
        this.wallpaperPropertyApplyTimer = setTimeout(() => {
            this.wallpaperPropertyApplyTimer = undefined;
            void this.flushWallpaperProperties();
        }, 60);
    }

    private async flushWallpaperProperties(): Promise<void> {
        if (this.resetting) { return; }
        if (this.wallpaperPropertyApplying) {
            this.wallpaperPropertyDirty = true;
            return;
        }
        const target = this.wallpaperPropertyPath;
        const current = resolveCurrentImagePath(
            getAppConfig().get<string>('imagePath') || ''
        );
        if (!current || this.normalizePath(current) !== this.normalizePath(target)) {
            return;
        }
        this.wallpaperPropertyApplying = true;
        try {
            const properties = getWallpaperPropertyOverrides(this.ctx.globalState, target);
            if (isWallpaperPkgPath(current)) {
                const applied = await PickList.applySceneProperties(properties);
                if (!applied) {
                    // CSS 里没有场景块（例如刚装好还没写入），退回一次完整应用。
                    await PickList.applyCurrentBackground();
                }
            } else {
                await PickList.applyCurrentBackground();
            }
            this.pushState(false);
        } catch (error) {
            console.error('[WallpaperStudio] Failed to apply wallpaper property:', error);
        } finally {
            this.wallpaperPropertyApplying = false;
            if (this.wallpaperPropertyDirty) {
                this.wallpaperPropertyDirty = false;
                this.scheduleWallpaperPropertyApply(this.wallpaperPropertyPath);
            }
        }
    }

    /** 高级页的「清除所有缓存与配置」：把扩展侧所有状态、缓存和设置恢复默认。 */
    private async resetAllState(): Promise<void> {
        if (this.resetting) { return; }
        this.resetting = true;
        try {
        await backupWallpaperState();
        cancelBackgroundSelection();
        PickList.stopAutoRandomTask();
        if (this.wallpaperPropertyApplyTimer) { clearTimeout(this.wallpaperPropertyApplyTimer); this.wallpaperPropertyApplyTimer = undefined; }
        this.wallpaperPropertyDirty = false;
        this.wallpaperSyncGeneration++;
        this.wallpaperSyncPromise = undefined;
        this.wallpaperCompletedKey = ''; // 重置已完成播放列表签名
        this.wallpaperBaseCompletedKey = ''; // 重置基础完成签名防止重置后误复用旧内存列表
        if (this.thumbnailWriteTimer) { clearTimeout(this.thumbnailWriteTimer); }
        this.pendingThumbnails.clear();
        await getAppConfig().update('autoStatus', false, true);
        if (!(await PickList.applyBackgroundPath('', { silent: true }))) { throw Error('背景未能关闭，重置未完成，请重试'); }
        await resetSharedLibrary();
        if (!(await clearRuntimeState())) { throw new Error('Failed to reset background state'); }
        await ensureWorkspaceRecord();
        for (const key of RESETTABLE_GLOBAL_STATE_KEYS) {
            await this.ctx.globalState.update(key, undefined);
        }
        await clearAllWallpaperCaches(this.thumbnails);

        this.lastAckRevision = 0;
        this.wallpaperEntries = [];
        this.wallpaperUser = '';
        this.wallpaperPlaylistNames = [];
        this.wallpaperPlaylistName = '';
        this.wallpaperNotice = '';
        this.notifiedWallpaperNotice = '';
        this.wallpaperLoading = false;
        this.wallpaperLoaded = 0;
        this.wallpaperTotal = 0;
        this.wallpaperLoadedOnce = false;
        this.wallpaperConfigPath = DEFAULT_WALLPAPER_CONFIG;
        this.sourceMode = DEFAULT_SOURCE_MODE;
        this.folderCache = undefined;

        await resetSettings();

        // 面板侧的缩略图 / 场景首帧 / 界面偏好也要一起丢掉。
        try {
            const purge: ExtensionMessage = { type: 'purgeLocalCache' };
            await this.view?.webview.postMessage(purge);
        } catch { /* view 可能已销毁 */ }

        onDidChangeGlobalState.fire();
        this.pushState();
        } finally { this.resetting = false; }
    }

    /** 当前实际生效的来源模式；模式选择本身不应被配置文件可用性覆盖。 */
    private currentSourceMode(): 'file' | 'folder' | 'wallpaper' {
        return normalizeSourceMode(this.sourceMode);
    }

    /** 面板右下角的轻量提示（避免用系统弹窗打断操作）。 */
    private toast(text: string, level: ToastLevel = 'info'): void {
        try {
            this.postMessage({ type: 'toast', text, level });
        } catch {
            // 视图已销毁时忽略。
        }
    }

    /**
     * 播放列表为空的提示只弹一次：每次同步都弹会把用户烦死。
     *
     * 只在 wallpaper 模式下提示，其他模式跟播放列表无关。
     */
    private notifyWallpaperNotice(): void {
        if (this.currentSourceMode() !== 'wallpaper') { return; }
        if (!this.wallpaperNotice || this.wallpaperNotice === this.notifiedWallpaperNotice) { return; }
        this.notifiedWallpaperNotice = this.wallpaperNotice;
        this.toast(this.wallpaperNotice, 'warning');
    }

    /**
     * 恢复当前列表中通过垃圾桶排除的壁纸（仅清空插件自身的排除名单，不修改 Wallpaper Engine 配置文件）。
     *
     * @returns 恢复完成时 resolve 的 Promise
     */
    private async restoreRemovedWallpapers(): Promise<void> {
        const removed = readRemovedWallpapers(this.ctx.globalState); // 读取当前已排除的壁纸路径名单
        if (!removed.length) {
            this.toast('当前没有已排除的壁纸', 'info'); // 名单为空时直接提示，不触发多余读写
            return; // 提前返回
        }
        await this.ctx.globalState.update(WALLPAPER_REMOVED_KEY, []); // 清空插件侧记录的排除名单
        if (!this.applyRemovedWallpapersInMemory() && this.galleryRequested) {
            await this.syncWallpaperPlaylist(); // 仅在内存快路径未命中且图库已打开时回退同步
        }
        this.toast(`已恢复 ${removed.length} 项已排除壁纸`, 'info'); // 提示已恢复的条目数量
        this.pushState(); // 立即推送最新列表状态给面板
    }

    /**
     * 生成不含移除名单的播放列表基础签名，用于判断 config.json 与列表选择是否未变。
     *
     * @returns 序列化后的配置路径、文件签名与播放列表名称键
     */
    private wallpaperPlaylistBaseKey(): string {
        let signature = 'missing'; // 文件不存在时使用固定占位签名
        try {
            signature = fileStatSignature(fs.statSync(this.wallpaperConfigPath), true); // 复用统一文件签名工具生成 stat 签名
        } catch { /* A newly created file invalidates the missing-file result. */ }
        return JSON.stringify([
            this.wallpaperConfigPath, signature,
            this.ctx.globalState.get<string>(WALLPAPER_PLAYLIST_KEY, '')
        ]); // 返回不含移除名单的基础键
    }

    /**
     * 生成包含移除名单的播放列表完整内容签名。
     *
     * @returns 序列化后的基础键与移除名单组合键
     */
    private wallpaperPlaylistContentKey(): string {
        return JSON.stringify([
            this.wallpaperPlaylistBaseKey(),
            readRemovedWallpapers(this.ctx.globalState)
        ]); // 组合基础键与当前移除名单
    }

    /**
     * 当 config.json、用户与所选播放列表均未变时，仅按最新移除名单在内存中刷新 active 状态，
     * 避免删除单张壁纸时重复读取 config.json 与 project.json。
     *
     * @returns 若命中已有内存列表并完成就地更新则返回 true，否则返回 false
     */
    private applyRemovedWallpapersInMemory(): boolean {
        if (this.wallpaperSyncPromise || !this.wallpaperBaseCompletedKey) { return false; } // 正在同步或尚未完成过加载时不就地更新
        const baseKey = this.wallpaperPlaylistBaseKey(); // 计算当前配置与列表的基础键
        const storedUser = this.ctx.globalState.get<string>(WALLPAPER_USER_KEY, ''); // 读取当前记住的用户
        if (this.wallpaperBaseCompletedKey !== JSON.stringify([baseKey, storedUser])) { return false; } // 配置或用户已变化则回退完整同步
        const removed = readRemovedWallpapers(this.ctx.globalState); // 读取最新的排除名单
        this.wallpaperEntries = applyRemovedWallpapers(this.wallpaperEntries, removed); // 仅在内存中刷新每项 active 标记
        if (this.wallpaperEntries.length) {
            rememberWallpaperPlaylist(this.wallpaperConfigPath, removed, this.wallpaperUser, this.wallpaperEntries, this.wallpaperPlaylistName); // 同步更新内存候选缓存
        }
        this.wallpaperCompletedKey = JSON.stringify([JSON.stringify([baseKey, removed]), storedUser]); // 推进已完成键避免后续重复扫描
        return true; // 已在内存中完成更新
    }

    /**
     * 重新读取 config.json 的播放列表。
     *
     * 只读「当前正在运行的用户」的节点：先按可信度判定用户，
     * 判定结果与上次不同就当作换账号，强制清缓存整份重读。
     *
     * @param force 为 true 时先清空 project.json 与 config.json 缓存，保证读到磁盘上的最新内容
     *              （「重新读取配置」按钮用）。
     * @returns 同步完成时 resolve 的 Promise
     */
    private syncWallpaperPlaylist(force = false): Promise<void> {
        const configPath = this.wallpaperConfigPath;
        const baseKey = this.wallpaperPlaylistBaseKey(); // 记录本次同步对应的基础键
        const contentKey = JSON.stringify([baseKey, readRemovedWallpapers(this.ctx.globalState)]); // 组合完整内容键
        const storedUser = this.ctx.globalState.get<string>(WALLPAPER_USER_KEY, '');
        const key = JSON.stringify([contentKey, storedUser]);
        if (!force && this.wallpaperSyncPromise && key === this.wallpaperSyncKey) { return this.wallpaperSyncPromise; }
        if (!force && !this.wallpaperSyncPromise && key === this.wallpaperCompletedKey) { return Promise.resolve(); }
        if (!force && this.applyRemovedWallpapersInMemory()) { return Promise.resolve(); } // 仅移除名单变化时直接内存刷新，不重读磁盘
        this.wallpaperCompletedKey = ''; // 重置已完成播放列表签名
        this.wallpaperBaseCompletedKey = ''; // 重置基础完成签名防止重置后误复用旧内存列表 // 开始新一轮同步前清掉旧基础键，防止失败后误复用
        const generation = ++this.wallpaperSyncGeneration;
        this.wallpaperSyncKey = key;
        const sync = this.syncWallpaperPlaylistImpl(force, generation, configPath, contentKey).then(success => {
            const currentUser = this.ctx.globalState.get<string>(WALLPAPER_USER_KEY, '');
            if (success && generation === this.wallpaperSyncGeneration && contentKey === this.wallpaperPlaylistContentKey()
                && (currentUser === storedUser || currentUser === this.wallpaperUser)) {
                this.wallpaperCompletedKey = JSON.stringify([contentKey, currentUser]);
                this.wallpaperBaseCompletedKey = JSON.stringify([baseKey, currentUser]); // 记录基础键供后续删除操作就地复用
            }
        });
        this.wallpaperSyncPromise = sync;
        void sync.then(() => undefined, () => undefined).finally(() => {
            if (this.wallpaperSyncPromise === sync) {
                this.wallpaperSyncPromise = undefined;
            }
        });
        return sync;
    }

    private async syncWallpaperPlaylistImpl(force: boolean, generation: number, configPath: string, contentKey: string): Promise<boolean> {
        const isCurrent = () => generation === this.wallpaperSyncGeneration && configPath === this.wallpaperConfigPath;
        this.wallpaperNotice = '';
        this.wallpaperLoading = true;
        this.wallpaperLoaded = 0;
        this.wallpaperTotal = 0;
        // 立刻让面板进入加载态（此时总数还没盘出来，显示 0/?），
        // 否则「没有壁纸」的空态会一直挂到解析结束。
        this.pushWallpaperLoadingProgress(true);
        try {
            if (!fs.existsSync(configPath)) {
                this.wallpaperEntries = [];
                this.wallpaperUser = '';
                this.wallpaperPlaylistNames = [];
                this.wallpaperPlaylistName = '';
                forgetWallpaperPlaylist();
                return true;
            }

            const stored = this.ctx.globalState.get<string>(WALLPAPER_USER_KEY, '');
            const { user, names, name } = readWallpaperPlaylistSelection(
                configPath, stored, this.ctx.globalState.get<string>(WALLPAPER_PLAYLIST_KEY, '')
            );
            const selectionChanged = name !== this.wallpaperPlaylistName
                || JSON.stringify(names) !== JSON.stringify(this.wallpaperPlaylistNames);
            this.wallpaperPlaylistNames = names;
            this.wallpaperPlaylistName = name;
            if (selectionChanged) { this.pushState(false); }
            const removed = readRemovedWallpapers(this.ctx.globalState);
            // 换用户等于换整个播放列表，项目元数据缓存也得一起丢。
            if (user && this.wallpaperUser && user !== this.wallpaperUser) { force = true; }
            if (force) {
                clearWallpaperProjectCache();
                forgetWallpaperPlaylist();
            }

            const entries = name
                ? await readWallpaperPlaylistAsync(
                    configPath,
                    removed,
                    user,
                    (loaded, total) => {
                        if (!isCurrent()) { return; }
                        this.wallpaperLoaded = loaded;
                        this.wallpaperTotal = total;
                        // 每项都上报；pushWallpaperLoadingProgress 内部按帧合并。
                        // 第一项（loaded=0）用来第一时间把总数告诉面板。
                        this.pushWallpaperLoadingProgress(loaded === 0);
                    },
                    force,
                    name
                )
                : [];
            if (!isCurrent()) { return false; }
            this.wallpaperUser = user;
            this.wallpaperEntries = entries;
            if (user && user !== stored) {
                await this.ctx.globalState.update(WALLPAPER_USER_KEY, user);
                if (!isCurrent()) { return false; }
            }
            if (!this.wallpaperEntries.length) {
                forgetWallpaperPlaylist();
                this.wallpaperNotice = name
                    ? `已保存的播放列表「${name}」中没有可用壁纸。`
                    : '没有找到已保存的播放列表，请在 Wallpaper Engine 中保存播放列表后重新读取配置。';
            } else {
                // 列表恢复了就允许下次空列表时重新提示。
                this.notifiedWallpaperNotice = '';
                // 随机 / 上一张 / 轮播的候选查询复用这份结果，不再同步重解析。
                if (contentKey === this.wallpaperPlaylistContentKey()) {
                    rememberWallpaperPlaylist(configPath, removed, user, entries, name);
                }
            }
            return true;
        } catch (error) {
            if (!isCurrent()) { return false; }
            this.wallpaperEntries = [];
            this.wallpaperPlaylistNames = [];
            this.wallpaperPlaylistName = '';
            forgetWallpaperPlaylist();
            this.wallpaperNotice = '读取 Wallpaper 播放列表失败，请检查 config.json 是否完整。';
            console.error('[WallpaperStudio] Failed to sync Wallpaper Engine playlist:', error);
            return false;
        } finally {
            // 只清标记，不在这里推送：调用方紧接着会 pushState，
            // 那份 state 同时带上新列表和 loading=false，面板不会先看到空列表。
            if (isCurrent()) {
                this.wallpaperLoading = false;
                this.wallpaperLoaded = this.wallpaperTotal;
                this.wallpaperLoadedOnce = true;
            }
        }
    }

    /**
     * 把场景预览页（WebWallGL + 场景脚本）的 webview URI 交给面板，面板用它当 iframe 源。
     * 页面写在统一用户缓存目录，发送前注册为 webview 允许根。
     */
    private async sendScenePreviewPage(): Promise<void> {
        const view = this.view;
        const webview = view?.webview;
        if (!view || !webview) { return; }
        try {
            const { filePath, regenerated } = await ensureWallpaperScenePreviewPage(
                this.ctx.extensionPath,
                CACHE_ROOT
            );
            this.ensureRootForFile(filePath);
            this.postMessage({
                type: 'scenePreviewPage',
                uri: webview.asWebviewUri(Uri.file(filePath)).toString() + `?runtime=${fs.statSync(filePath).mtimeMs}`,
                // 面板把这份页面写进 srcdoc 时必须给内联脚本补上同一个 nonce。
                nonce: this.webviewNonce,
                regenerated
            }, view);
        } catch (error) {
            this.postMessage({
                type: 'scenePreviewPage',
                uri: '',
                error: error instanceof Error ? error.message : String(error)
            }, view);
        }
    }

    /**
     * Convert a local file path to a webview-safe URI.
     *
     * 在线地址不会原样返回：直接把 https 地址塞进 <img src> 会让每次 pushState
     * 都重新向云存储发请求(最近列表 20 条 = 20 个请求)，白烧流量费。图片下载后
     * 已落在缓存目录里，这里只引用那份本地副本；没有副本就返回空串走占位图。
     *
     * `cacheEntries` 由批量调用方预读一次，避免逐条 readdir。
     */
    private toWebviewUri(p: string): string {
        if (!p) { return ''; }
        const local = p;
        try {
            const stat = fs.statSync(local); // 直接 stat 校验存在并取签名，省去前置 existsSync 的重复系统调用
            this.ensureRootForFile(local);
            const uri = this.view!.webview.asWebviewUri(Uri.file(local)).toString();
            return `${uri}?v=${stat.mtimeMs}-${stat.size}-${stat.ctimeMs}`;
        } catch {
            return '';
        }
    }

    private basename(p: string): string {
        return path.basename(p || '');
    }

    /** Seed initial allowed roots: extension dist, workspace folders, global/extension storage. */
    private seedAllowedRoots(): void {
        const add = (p: string | undefined) => {
            if (p) { this.allowedRoots.add(path.normalize(p)); }
        };
        add(Uri.joinPath(this.ctx.extensionUri, 'webview-dist').fsPath);
        add(Uri.joinPath(this.ctx.extensionUri, 'resources').fsPath);
        add(this.ctx.globalStorageUri?.fsPath);
        add(this.ctx.storageUri?.fsPath);
        add(CACHE_ROOT);
        const current = resolveCurrentImagePath(getAppConfig().get<string>('imagePath') || '');
        if (current) { add(path.dirname(current)); }
        add(expandPathVariables(getAppConfig().get<string>('randomImageFolder') || ''));
        for (const file of getLocalFiles()) { add(path.dirname(file)); }
        for (const directory of readWallpaperResourceDirectories(this.wallpaperConfigPath,
            this.ctx.globalState.get<string>(WALLPAPER_USER_KEY, ''),
            this.ctx.globalState.get<string>(WALLPAPER_PLAYLIST_KEY, ''))) { add(directory); }
        (workspace.workspaceFolders || []).forEach(f => add(f.uri.fsPath));
    }

    /** Register the directory containing the given file path as a localResourceRoot. */
    private ensureRootForFile(filePath: string): void {
        const dir = path.normalize(path.dirname(filePath));
        if (!dir || this.isCovered(dir)) { return; }
        this.allowedRoots.add(dir);
        if (this.view && !this.rootsUpdatePending) {
            this.rootsUpdatePending = true;
            const view = this.view;
            // Explicitly importing new locations may require one permissions update.
            // Never reload once per file while constructing a gallery snapshot.
            void Promise.resolve().then(() => {
                this.rootsUpdatePending = false;
                if (this.view !== view) { return; }
                view.webview.options = { enableScripts: true, localResourceRoots: this.computeRootUris() };
            });
        }
    }

    /** Check whether `dir` is already inside any registered root. */
    private isCovered(dir: string): boolean {
        const target = normalizeComparablePath(dir);
        for (const root of this.allowedRoots) {
            if (target === normalizeComparablePath(root) || isPathInsideFolder(dir, root)) { return true; }
        }
        return false;
    }

    private computeRootUris(): Uri[] {
        return Array.from(this.allowedRoots).map(p => Uri.file(p));
    }

    private getHtml(webview: Webview): string {
        const result = buildStudioWebviewHtml({
            extensionPath: this.ctx.extensionPath,
            cspSource: webview.cspSource,
            sourceMode: this.currentSourceMode()
        });
        this.webviewNonce = result.nonce;
        return result.html;
    }
}
