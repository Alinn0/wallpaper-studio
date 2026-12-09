/**
 * Single source of truth for extension globalState / shared library keys.
 * Zero runtime dependencies so every host module and isolated test can import safely.
 */

export const SOURCE_MODE_KEY = 'wallpaperStudioSourceMode';
export const LOCAL_FILES_KEY = 'wallpaperStudioLocalFiles';
export const FOLDER_REMOVED_KEY = 'wallpaperStudioFolderRemoved';
export const WALLPAPER_CONFIG_KEY = 'wallpaperStudioWallpaperConfig';
export const WALLPAPER_USER_KEY = 'wallpaperStudioWallpaperUser';
export const WALLPAPER_PLAYLIST_KEY = 'wallpaperStudioWallpaperPlaylist';
export const WALLPAPER_REMOVED_KEY = 'wallpaperStudioWallpaperRemoved';
export const WALLPAPER_PROPERTIES_KEY = 'wallpaperStudioWallpaperProperties';
export const LOCALE_KEY = 'wallpaperStudioLocale';

/** Keys stored in ~/.wallpaper-studio/library.json and shared across VS Code profiles. */
export const LIBRARY_KEYS: string[] = [
    SOURCE_MODE_KEY,
    LOCAL_FILES_KEY,
    WALLPAPER_CONFIG_KEY,
    WALLPAPER_USER_KEY,
    WALLPAPER_PLAYLIST_KEY,
    WALLPAPER_REMOVED_KEY,
    FOLDER_REMOVED_KEY,
    WALLPAPER_PROPERTIES_KEY
];

/** Legacy globalState keys written by earlier versions before unified disk storage. */
export const LEGACY_GLOBAL_STATE_KEYS: readonly string[] = [
    'wallpaperStudioRecentImages',
    'wallpaperStudioDefaultModeWallpaper',
    'wallpaperStudioWallpaperEnabled',
    'wallpaperStudioOnlineFolder',
    'wallpaperStudioOnlineImageList',
    'wallpaperStudioSingleImageSource',
    'wallpaperStudio.windowOpacity',
    'wallpaperStudio.workspaceOpacity',
    'wallpaperStudio.windowBlur',
    'wallpaperStudio.workspaceBlur',
    'wallpaperStudio.globalImage',
    'wallpaperStudio.windowImages',
    'wallpaperStudio.workspaceImages',
    'wallpaperStudio.workspacePaths',
    'wallpaperStudioCacheReset20261101-v2'
];

/** All keys cleared during a full user-initiated reset. */
export const RESETTABLE_GLOBAL_STATE_KEYS: readonly string[] = [
    ...LIBRARY_KEYS,
    ...LEGACY_GLOBAL_STATE_KEYS
];
