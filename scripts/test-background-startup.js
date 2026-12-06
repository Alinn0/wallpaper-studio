'use strict';
require('./test-env');
const assert = require('assert').strict;
const vm = require('vm');
const { createWorkbenchRuntime } = require('../out/workbenchRuntime');
const code = createWorkbenchRuntime({
    escapedDesktopUrl: 'file:///background.css', webCssPath: '', cssFileName: 'background.css',
    workbenchJsName: 'workbench.js', relativePlaceholder: '__ROOT__',
    bootstrapCssFileName: 'bootstrap.css', perWindowBackground: true, sharedCssToken: 'shared'
});
// Execute the generated status-bar hook, including its actual retry schedule.
const hook = code.slice(code.indexOf('// 1. Event Hook:'), code.indexOf('// 2. Backup Hook:'));
function fixture(initiallyPresent) {
    let present = initiallyPresent, callback;
    const statusBar = { textContent: 'wallpaper-studio-reload-trigger:css:1:window123' };
    const loads = [], timers = [], w = {};
    vm.runInNewContext(hook, {
        window: w, console: { log() {}, error(e) { throw e; } },
        document: { readyState: 'complete', querySelector: () => present ? statusBar : null, getElementById: () => null },
        MutationObserver: class { constructor(fn) { callback = fn; } observe() {} },
        registerObserver: observer => observer, registerTimer: timer => timer,
        setTimeout: (fn, delay) => timers.push({ fn, delay }),
        cssUrlForToken: token => 'css:' + token,
        scheduleLoadCss: (...args) => loads.push(args)
    });
    return { w, loads, timers, statusBar, attach() { present = true; timers.shift().fn(); }, mutate() { callback([{ target: statusBar }]); } };
}
const existing = fixture(true);
assert.equal(existing.w.__wallpaperStudioCssUrl, 'css:window123', 'consume trigger published before observer attachment');
assert.equal(existing.loads[0][2], true, 'first load must bypass stale CSS cache');
existing.statusBar.textContent = 'wallpaper-studio-reload-trigger:css:2:window456';
existing.mutate();
assert.equal(existing.w.__wallpaperStudioCssUrl, 'css:window456', 'later notifications still switch CSS');
const count = existing.loads.length;
existing.mutate();
assert.equal(existing.loads.length, count, 'reattachment/repeated mutations cannot replay a notification');
let reloads = 0;
existing.w.__wallpaperStudioBootstrap = { reload() { reloads++; } };
existing.statusBar.textContent = 'wallpaper-studio-reload-trigger:js:3:window456';
existing.mutate(); existing.mutate();
assert.equal(reloads, 1, 'an existing JS notification cannot cause a reload loop');
const late = fixture(false);
assert.ok(late.timers[0].delay < 1000, 'find status bar before the one-second trigger expires');
late.attach();
assert.equal(late.w.__wallpaperStudioCssUrl, 'css:window123');
console.log('PASS startup consumes existing notifications, catches late status bars and handles subsequent updates');

const { STARTUP_BACKGROUND_JS, startupFolderTokens } = require('../out/startupBackground');
const crypto = require('crypto');
const { normalizeComparablePath } = require('../out/pathComparison');
const folder = process.platform === 'win32' ? 'C:\\Walls\\Project A' : '/home/walls/Project A';
const normalized = normalizeComparablePath(folder).replace(/\\+/g, '/').replace(/\/+$/, '');
const token = crypto.createHash('md5').update(normalized).digest('hex').slice(0, 8);
const folders = startupFolderTokens({ [token]: folder, deadbeef: '/wrong/folder' });
assert.deepEqual(Object.keys(folders), [normalized]);
const box = {};
vm.runInNewContext(STARTUP_BACKGROUND_JS, box);
const target = config => ({ vscode: { context: { configuration: () => config } } });
const resolve = config => box.resolveStartupCssToken(target(config), folders, process.platform === 'win32');
assert.equal(resolve({ workspace: { uri: { scheme: 'file', path: process.platform === 'win32' ? '/C:/Walls/Project A' : folder } } }), token);
assert.equal(resolve({ workspace: { uri: { scheme: 'file', path: '/unknown' } } }), 'bootstrap');
assert.equal(resolve({ workspace: { configPath: { path: '/multi.code-workspace' } } }), 'bootstrap');
assert.equal(resolve({ remoteAuthority: 'ssh-remote+host', workspace: {} }), 'bootstrap');
assert.equal(resolve(undefined), 'bootstrap');
assert.equal(resolve({}), 'noworkspace');
assert.equal(box.resolveStartupCssToken({}, folders, true), 'bootstrap');
assert.equal(box.resolveStartupCssToken(target({ workspace: { uri: { scheme: 'file', authority: 'Server', path: '/Share/Folder' } } }), { '//server/share/folder': 'unc' }, true), 'unc');
assert.equal(existing.w.__wallpaperStudioHostReady, true);
console.log('PASS early folder restore matches host tokens and isolates unknown, remote and multi-root windows');

const ts = require('typescript');
const ast = ts.createSourceFile('runtime.js', code, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
let applyFunction;
function visit(node) {
    if (ts.isFunctionDeclaration(node) && node.name?.text === 'applyToWindow') applyFunction = node.getText(ast);
    ts.forEachChild(node, visit);
}
visit(ast);
const actions = [], mainWindow = {};
const sceneBox = { window: mainWindow, isWindowAlive: () => true, lastCss: 'scene-css', lastVideoConfig: null,
    lastSceneConfig: { url: 'ws://old-process/scene', poster: 'cover.jpg' },
    applyStyle: () => actions.push('style'), clearStartupWallpaperCover: () => actions.push('clear-cover'),
    applyWallpaperHandoff: () => actions.push('live') };
vm.runInNewContext(applyFunction, sceneBox);
sceneBox.applyToWindow(mainWindow);
assert.deepEqual(actions, ['style', 'clear-cover'], 'cold scene clears artwork without opening stale transport');
mainWindow.__wallpaperStudioHostReady = true;
sceneBox.applyToWindow(mainWindow);
assert.equal(actions.at(-1), 'live', 'host handshake enables the real scene');
actions.length = 0; mainWindow.__wallpaperStudioHostReady = false;
sceneBox.lastSceneConfig = null; sceneBox.lastVideoConfig = { url: 'vscode-file://vscode-app/video.mp4' };
sceneBox.applyToWindow(mainWindow);
assert.deepEqual(actions, ['live'], 'local video starts before extension activation');
console.log('PASS generated runtime starts video early and delays scene transport until host handshake');

mainWindow.__wallpaperStudioHostReady = false;
sceneBox.lastSceneConfig = { url: 'ws://expired/scene', cacheKey: 'a'.repeat(64), receipt: 'ws://expired/receipt' };
let early;
sceneBox.applyWallpaperHandoff = (_w, css, video, scene) => { early = { css, video, scene }; };
sceneBox.applyToWindow(mainWindow);
assert.equal(early.scene.startupOnly, true);
assert.equal(early.scene.receipt, undefined, 'startup never sends stale host receipts');
assert.equal(early.css, 'scene-css');
assert.equal(sceneBox.lastSceneConfig.startupOnly, undefined, 'do not mutate persisted configuration');
mainWindow.__wallpaperStudioHostReady = true;
sceneBox.applyToWindow(mainWindow);
assert.equal(early.scene.startupOnly, undefined, 'host takes over with current transport');
console.log('PASS cached startup is scoped to selected configuration and hands off to live host');
