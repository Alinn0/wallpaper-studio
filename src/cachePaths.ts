import * as os from 'os';
import * as path from 'path';

/** Resolve the unified data directory shared across profiles and workspaces. */
export function resolveDataDir(): string {
    return process.env.WALLPAPER_STUDIO_DATA_DIR || path.join(os.homedir(), '.wallpaper-studio');
}

/** All persistent plugin caches share one root across profiles and workspaces. */
export const CACHE_ROOT = resolveDataDir();
export const SCENE_CACHE_DIR = path.join(CACHE_ROOT, 'scene-assets');

export const NO_WORKSPACE_KEY = 'no-workspace';
export const NO_WORKSPACE_CSS_TOKEN = 'noworkspace';

/** Map a workspace record key to its CSS filename token. */
export function workspaceKeyToCssToken(workspaceKey: string | undefined): string {
    return !workspaceKey || workspaceKey === NO_WORKSPACE_KEY ? NO_WORKSPACE_CSS_TOKEN : workspaceKey;
}
