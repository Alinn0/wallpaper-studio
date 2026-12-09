import * as crypto from 'crypto';
import * as fs from 'fs';
import * as path from 'path';

/** 构建产物（约 500KB）进程内缓存，避免每次打开面板都读盘。 */
let indexHtmlCache = '';
let indexHtmlPath = '';

export interface StudioWebviewHtmlOptions {
    extensionPath: string;
    cspSource: string;
    sourceMode: 'file' | 'folder' | 'wallpaper';
}

export interface StudioWebviewHtmlResult {
    html: string;
    nonce: string;
}

function fallbackHtml(message: string): string {
    return `<!doctype html><html><body style="font-family:sans-serif;padding:16px;color:#ccc;background:#1e1e1e">
            <h3>Wallpaper Studio</h3>
            <p>${message}</p>
        </body></html>`;
}

/**
 * 读取内联单文件 Webview HTML 并注入 CSP、nonce 与初始模式 meta。
 */
export function buildStudioWebviewHtml(options: StudioWebviewHtmlOptions): StudioWebviewHtmlResult {
    const indexFile = path.join(options.extensionPath, 'webview-dist', 'index.html');
    let html = '';
    try {
        if (!indexHtmlCache || indexHtmlPath !== indexFile) {
            indexHtmlCache = fs.readFileSync(indexFile, 'utf8');
            indexHtmlPath = indexFile;
        }
        html = indexHtmlCache;
    } catch {
        return {
            html: fallbackHtml('webview-dist/index.html not found. Run `npm run build:webview`.'),
            nonce: ''
        };
    }

    const nonce = crypto.randomBytes(16).toString('base64');
    // img-src/media-src 不放开 https:：所有预览均引用本地资源。
    // 场景首帧预览作为 srcdoc 子框架运行会继承此策略，需要 unsafe-eval、worker-src/blob: 与 connect-src cspSource。
    const csp = [
        `default-src 'none'`,
        `img-src ${options.cspSource} data: blob:`,
        `media-src ${options.cspSource} data: blob:`,
        `style-src ${options.cspSource} 'unsafe-inline'`,
        `font-src ${options.cspSource} data: blob:`,
        `script-src 'nonce-${nonce}' 'unsafe-eval'`,
        `connect-src ${options.cspSource} data: blob:`,
        `worker-src ${options.cspSource} blob:`,
        `frame-src ${options.cspSource}`
    ].join('; ');

    // Always use our own CSP so the nonce below matches; drop any CSP shipped in the build.
    html = html.replace(/<meta[^>]+http-equiv=["']Content-Security-Policy["'][^>]*>/gi, '');
    html = html.replace(
        /<head[^>]*>/i,
        m => `${m}\n<meta http-equiv="Content-Security-Policy" content="${csp}">\n<meta name="wallpaper-studio-source-mode" content="${options.sourceMode}">\n<meta name="wallpaper-studio-view-session" content="${nonce}">`
    );

    // The lookahead requires a real tag start (`<script>` / `<script ...` / `<script/`),
    // preventing false matches inside JS string/regex literals in the bundle.
    html = html.replace(/<script(?=[\s>/])(?![^>]*\bnonce=)/gi, m => `${m} nonce="${nonce}"`);

    return { html, nonce };
}
