import * as crypto from 'crypto';
import { normalizeComparablePath } from './pathComparison';

/** Only local folder records whose token agrees with their path may boot early. */
export function startupFolderTokens(paths: Record<string, string>): Record<string, string> {
    const result: Record<string, string> = {};
    for (const [token, folder] of Object.entries(paths)) {
        const normalized = normalizeComparablePath(folder).replace(/\\+/g, '/').replace(/\/+$/, '');
        if (crypto.createHash('md5').update(normalized).digest('hex').slice(0, 8) === token) {
            result[normalized] = token;
        }
    }
    return result;
}

export const STARTUP_BACKGROUND_JS = String.raw`
function resolveStartupCssToken(targetWindow, folders, windows) {
    try {
        const context = targetWindow.vscode && targetWindow.vscode.context;
        const config = context && context.configuration();
        if (!config || config.remoteAuthority) return 'bootstrap';
        if (!config.workspace) return 'noworkspace';
        const uri = config.workspace.uri;
        // Multi-root workspaces and unknown versions wait for the host handshake.
        if (!uri || uri.scheme !== 'file' || typeof uri.path !== 'string') return 'bootstrap';
        let folder = uri.path;
        if (uri.authority) folder = '//' + uri.authority + folder;
        else if (windows) folder = folder.replace(/^\/([a-z]:)/i, '$1');
        folder = folder.replace(/\\/g, '/').replace(/\/+$/, '');
        if (windows) folder = folder.toLowerCase();
        return folders[folder] || 'bootstrap';
    } catch (error) { return 'bootstrap'; }
}
`;
