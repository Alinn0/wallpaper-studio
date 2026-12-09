import { reactive } from 'vue';
import { useBridge } from './useBridge';
import type { SceneRenderConfig } from '../../../src/sceneRender';
import type { WallpaperProperty } from '../../../src/wallpaperTypes';
import type { ExtensionStatePayload } from '../../../src/webviewProtocol';
export type { WallpaperProperty } from '../../../src/wallpaperTypes';


/**
 * Reactive snapshot of extension-side configuration mirrored into the webview.
 * The extension pushes a 'state' message; the bridge listener writes here.
 */
export interface StudioConfig {
    opacity: number;
    blur: number;
    imagePath: string;
    /** Temporary selection while the host prepares the actual background. */
    imageLoading: boolean;
    imagePathDisplay: string;     // webview URI for <img src>
    imagePathLabel: string;
    imageProjectPreview: string;
    pinnedImagePath: string;
    /** 当前背景（三种来源通用）的完整 Wallpaper Engine 配置项 */
    imageProperties: WallpaperProperty[];
    /** 当前背景的项目声明（交给场景渲染器，缺了它属性值绑不回画面） */
    imageProject?: unknown;
    sceneRender?: SceneRenderConfig;
    autoStatus: boolean;
    autoInterval: number;
    targetFps: number;
    /** undefined until the first host snapshot; 0 means not measured. */
    maxFps?: number;
    sizeModel: string;
    blendModel: string;
    randomImageFolder: string;
    /** false = 所有窗口共用一张背景图（旧版行为） */
    perWindowBackground: boolean;
}

export interface StudioState {
    libraryError: string;
    sourceMode: 'file' | 'folder' | 'wallpaper';
    localFiles: Array<{ path: string; display: string; name: string; properties?: WallpaperProperty[] }>;
    folderImages: Array<{ path: string; display: string; name: string; properties?: WallpaperProperty[] }>;
    folderImagesTotal: number;
    wallpaperConfigPath: string;
    wallpaperPlaylistNames: string[];
    wallpaperPlaylistName: string;
    wallpaperConfigEnabled: boolean;
    /** 播放列表为空时的具体原因（只在 wallpaper 模式有值）。 */
    wallpaperNotice?: string;
    wallpaperLoading: boolean;
    wallpaperLoaded: number;
    wallpaperTotal: number;
    /** 扩展侧是否已经完成过一次播放列表读取；false 时面板必须显示加载态。 */
    wallpaperLoadedOnce: boolean;
    wallpaperPlaylist: Array<{
        path: string;
        title: string;
        description: string;
        preview: string;
        mediaSource: string;
        sceneSource: string;
        active: boolean;
        properties: WallpaperProperty[];
    }>;
}

export const config = reactive<StudioConfig>({
    opacity: 0.2,
    blur: 0,
    imagePath: '',
    imageLoading: false,
    imagePathDisplay: '',
    imagePathLabel: '',
    imageProjectPreview: '',
    pinnedImagePath: '',
    imageProperties: [],
    imageProject: undefined,
    autoStatus: false,
    autoInterval: 0,
    targetFps: 60,
    sizeModel: 'cover',
    blendModel: 'auto',
    randomImageFolder: '',
    perWindowBackground: true,
});

function initialSourceMode(): StudioState['sourceMode'] {
    if (typeof document === 'undefined') { return 'wallpaper'; }
    const session = document.querySelector?.('meta[name="wallpaper-studio-view-session"]')?.getAttribute('content');
    const saved = useBridge().getState<{ sourceSnapshot: { session: string; mode: string } }>().sourceSnapshot;
    // A permissions-only reload reuses the HTML; a fresh host render has a new session.
    const mode = session && saved?.session === session ? saved.mode
        : document.querySelector?.('meta[name="wallpaper-studio-source-mode"]')?.getAttribute('content');
    return mode === 'file' || mode === 'folder' ? mode : 'wallpaper';
}

export const state = reactive<StudioState>({
    libraryError: '',
    sourceMode: initialSourceMode(),
    localFiles: [],
    folderImages: [],
    folderImagesTotal: 0,
    wallpaperConfigPath: '',
    wallpaperPlaylistNames: [],
    wallpaperPlaylistName: '',
    wallpaperConfigEnabled: false,
    wallpaperNotice: '',
    wallpaperLoading: false,
    wallpaperLoaded: 0,
    wallpaperTotal: 0,
    wallpaperLoadedOnce: false,
    wallpaperPlaylist: []
});

export interface StudioBrand {
    logo: string;
    name: string;
}

export const brand = reactive<StudioBrand>({
    logo: '',
    name: ''
});

/**
 * 本地正在编辑的字段追踪：
 * - 优先使用递增版本号（revision）：宿主回推 state 时携带已确认的 ackRevision，
 *   只跳过 revision > ackRevision 的在途修改，宿主落盘回推后立刻解除屏蔽，不依赖猜测时间窗；
 * - 保留 markDirty 时间窗作为不带 revision 的旧调用兜底。
 */
type DirtyScope = 'config' | 'state';
let localRevision = 0;
const dirtyRevision: Record<DirtyScope, Map<string, number>> = {
    config: new Map(),
    state: new Map()
};
const dirtyUntil: Record<DirtyScope, Map<string, number>> = {
    config: new Map(),
    state: new Map()
};

export function nextRevision(scope: DirtyScope, key: string): number {
    const rev = ++localRevision;
    dirtyRevision[scope].set(key, rev);
    return rev;
}

export function clearRevision(scope: DirtyScope, key: string): void {
    dirtyRevision[scope].delete(key);
    dirtyUntil[scope].delete(key);
}

export function isRevisionPending(scope: DirtyScope, key: string): boolean {
    return dirtyRevision[scope].has(key);
}

export function markDirty(scope: DirtyScope, key: string, ms: number) {
    const until = Date.now() + ms;
    const map = dirtyUntil[scope];
    if ((map.get(key) ?? 0) < until) { map.set(key, until); }
}

function acknowledgeRevision(ackRevision: number | undefined): void {
    if (typeof ackRevision !== 'number' || ackRevision <= 0) { return; }
    for (const scope of ['config', 'state'] as const) {
        const map = dirtyRevision[scope];
        for (const [key, rev] of map) {
            if (rev <= ackRevision) { map.delete(key); }
        }
    }
}

function isDirty(scope: DirtyScope, key: string): boolean {
    if (dirtyRevision[scope].has(key)) { return true; }
    const map = dirtyUntil[scope];
    const until = map.get(key);
    if (until === undefined) { return false; }
    if (Date.now() < until) { return true; }
    map.delete(key);
    return false;
}

function assignClean(scope: DirtyScope, target: Record<string, any>, src: Record<string, any>) {
    for (const k of Object.keys(src)) {
        if (!isDirty(scope, k)) { target[k] = src[k]; }
    }
}

export function applyState(data: ExtensionStatePayload | any, ackRevision?: number) {
    if (!data) { return; }
    acknowledgeRevision(ackRevision);
    if (data.config) { assignClean('config', config, data.config); }
    if (data.state)  { assignClean('state', state, data.state); }
    if (data.state?.sourceMode && typeof document !== 'undefined') {
        const session = document.querySelector?.('meta[name="wallpaper-studio-view-session"]')?.getAttribute('content');
        if (session) { useBridge().patchState({ sourceSnapshot: { session, mode: state.sourceMode } }); }
    }
    if (typeof data.brandLogo === 'string') { brand.logo = data.brandLogo; }
    if (typeof data.brandName === 'string') { brand.name = data.brandName; }
}
