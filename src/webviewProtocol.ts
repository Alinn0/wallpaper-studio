import type { SceneRenderConfig } from './sceneRender';
import type { WallpaperProperty } from './wallpaperTypes';

/**
 * Protocol shared by the extension host and the Vue webview.
 *
 * Keep values that cross the webview boundary here so the two build targets
 * cannot silently drift apart.
 */

export const ActionType = {
    SelectPictures: 1,
    AddDirectory: 2,
    ManualSelection: 3,
    UpdateBackground: 4,
    BackgroundOpacity: 5,
    InputPath: 6,
    CloseBackground: 7,
    ReloadWindow: 8,
    CloseMenu: 9,
    MoreMenu: 12,
    OpenExternalUrl: 13,
    OpenFilePath: 14,
    SizeModeMenu: 15,
    SetSizeMode: 16,
    BackgroundBlur: 18,
    AutoRandomSettings: 20,
    OpenCacheFolder: 21
} as const;

export type ActionTypeValue = typeof ActionType[keyof typeof ActionType];

export type WebviewMessage =
    | { type: 'ready' }
    | { type: 'refresh' }
    | { type: 'loadGallery' }
    | { type: 'runAction'; action: number; path?: string }
    | { type: 'setConfig'; key: string; value: unknown; revision?: number }
    | { type: 'saveDisplayFps'; maxFps: number; overwrite: boolean }
    | { type: 'setGlobalState'; key: string; value: unknown }
    | { type: 'setSourceMode'; mode: 'file' | 'folder' | 'wallpaper' }
    | { type: 'selectWallpaperConfig' }
    | { type: 'selectWallpaperPlaylist'; name: string }
    | { type: 'restoreRemovedWallpapers' }
    | { type: 'randomWallpaper' }
    | { type: 'previousWallpaper' }
    | { type: 'useWallpaper'; path: string }
    | { type: 'setWallpaperPinned'; path: string; pinned: boolean }
    | { type: 'removeWallpaper'; path: string }
    | { type: 'removePlaylistItem'; path: string; mode: 'file' | 'folder' | 'wallpaper' }
    | { type: 'revealInExplorer'; path: string }
    | { type: 'setWallpaperProperty'; path: string; key: string; value: unknown; revision?: number }
    | { type: 'setWallpaperProperties'; path: string; properties: Record<string, unknown>; revision?: number }
    | { type: 'cacheThumbnail'; key: string; value: string }
    | { type: 'readThumbnails'; keys: string[]; requestId: number }
    | { type: 'scenePreviewPage' }
    | { type: 'openExternal'; url: string }
    | { type: 'resetAll' };

export interface StudioFileItem {
    path: string;
    display: string;
    name: string;
    properties?: WallpaperProperty[];
}

export interface StudioPlaylistItem {
    path: string;
    title: string;
    description: string;
    preview: string;
    mediaSource: string;
    sceneSource: string;
    active: boolean;
    properties: WallpaperProperty[];
}

export interface ExtensionStatePayload {
    locale?: 'en' | 'zh';
    brandLogo?: string;
    brandName?: string;
    config?: Partial<{
        opacity: number;
        blur: number;
        imagePath: string;
        imageLoading: boolean;
        imagePathDisplay: string;
        imagePathLabel: string;
        imageProjectPreview: string;
        pinnedImagePath: string;
        imageProperties: WallpaperProperty[];
        imageProject?: unknown;
        sceneRender?: SceneRenderConfig;
        autoStatus: boolean;
        autoInterval: number;
        targetFps: number;
        maxFps: number;
        sizeModel: string;
        blendModel: string;
        randomImageFolder: string;
        perWindowBackground: boolean;
    }>;
    state?: Partial<{
        libraryError: string;
        sourceMode: 'file' | 'folder' | 'wallpaper';
        localFiles: StudioFileItem[];
        folderImages: StudioFileItem[];
        folderImagesTotal: number;
        wallpaperConfigEnabled: boolean;
        wallpaperConfigPath: string;
        wallpaperPlaylistNames: string[];
        wallpaperPlaylistName: string;
        wallpaperNotice: string;
        wallpaperLoading: boolean;
        wallpaperLoadedOnce: boolean;
        wallpaperLoaded: number;
        wallpaperTotal: number;
        wallpaperPlaylist: StudioPlaylistItem[];
    }>;
}

export type ToastLevel = 'info' | 'warning' | 'error';

export type ExtensionMessage =
    | { type: 'state'; data: ExtensionStatePayload; ackRevision?: number }
    | { type: 'wallpaper-loading'; loading: boolean; loaded: number; total: number }
    | { type: 'navigate'; tab: string }
    | { type: 'purgeLocalCache' }
    | { type: 'toast'; text: string; level: ToastLevel }
    | { type: 'thumbnails'; data: Record<string, string> }
    | { type: 'thumbnailLookup'; requestId: number; data: Record<string, string> }
    | { type: 'scenePreviewPage'; uri: string; nonce?: string; regenerated?: boolean; error?: string };

function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isOptionalRevision(value: unknown): boolean {
    return value === undefined || (typeof value === 'number' && Number.isSafeInteger(value) && value >= 0);
}

export function isWebviewMessage(value: unknown): value is WebviewMessage {
    if (!isRecord(value)) { return false; }
    const text = (key: string) => typeof value[key] === 'string';
    const mode = () => ['file', 'folder', 'wallpaper'].includes(value.mode as string);
    const hasValue = () => Object.prototype.hasOwnProperty.call(value, 'value');
    switch (value.type) {
        case 'ready': case 'refresh': case 'loadGallery':
        case 'selectWallpaperConfig': case 'restoreRemovedWallpapers':
        case 'randomWallpaper': case 'previousWallpaper':
        case 'scenePreviewPage': case 'resetAll': return true;
        case 'runAction':
            return Object.values(ActionType).includes(value.action as ActionTypeValue)
                && (value.path === undefined || text('path'));
        case 'setConfig': return text('key') && hasValue() && isOptionalRevision(value.revision);
        case 'setGlobalState': return text('key') && hasValue();
        case 'saveDisplayFps':
            return typeof value.maxFps === 'number' && Number.isFinite(value.maxFps)
                && value.maxFps > 0 && typeof value.overwrite === 'boolean';
        case 'setSourceMode': return mode();
        case 'selectWallpaperPlaylist': return text('name');
        case 'useWallpaper': case 'removeWallpaper': case 'revealInExplorer': return text('path');
        case 'setWallpaperPinned': return text('path') && typeof value.pinned === 'boolean';
        case 'removePlaylistItem': return text('path') && mode();
        case 'setWallpaperProperty': return text('path') && text('key') && hasValue() && isOptionalRevision(value.revision);
        case 'setWallpaperProperties': return text('path') && isRecord(value.properties) && isOptionalRevision(value.revision);
        case 'cacheThumbnail': return text('key') && text('value');
        case 'readThumbnails':
            return Array.isArray(value.keys) && value.keys.every(key => typeof key === 'string')
                && Number.isSafeInteger(value.requestId);
        case 'openExternal': return text('url') && (value.url as string).toLowerCase().startsWith('https://');
        default: return false;
    }
}
