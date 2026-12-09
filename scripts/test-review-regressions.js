'use strict';
require('./test-env');
const assert = require('assert').strict;
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { createRequire } = require('module');

function load(file, stubs = {}, globals = {}) {
    const filename = path.resolve(file);
    const nativeRequire = createRequire(filename);
    const module = { exports: {} };
    vm.runInNewContext(fs.readFileSync(filename, 'utf8'), {
        module, exports: module.exports,
        require: name => Object.hasOwn(stubs, name) ? stubs[name] : nativeRequire(name),
        console, process, Buffer, setTimeout, clearTimeout, setInterval, clearInterval, ...globals
    }, { filename });
    return module.exports;
}
class Emitter {
    constructor() {
        this.listeners = new Set();
        this.event = fn => { this.listeners.add(fn); return { dispose: () => this.listeners.delete(fn) }; };
    }
    fire(value) { this.listeners.forEach(fn => fn(value)); }
}
let failures = 0;
async function test(name, run) {
    try { await run(); console.log(`PASS ${name}`); }
    catch (error) { failures++; console.error(`FAIL ${name}:`, error); }
}
async function waitFor(check) {
    const deadline = Date.now() + 5000;
    while (!check()) {
        assert.ok(Date.now() < deadline, 'background installation did not start');
        await new Promise(resolve => setTimeout(resolve, 5));
    }
}

async function main() {
    await test('failed and superseded applications never persist; explicit empty path clears', async () => {
        let current = 'old.png', behavior = 'throw';
        const saves = [], notices = [], domOptions = [], pending = new Map();
        const selection = require('../out/backgroundSelection');
        const selections = [];
        const subscription = selection.onDidChangeBackgroundSelection(() =>
            selections.push(selection.getPendingBackgroundSelection('workspace')));
        const gs = new Map();
        const config = { imagePath: '', opacity: 0.2, blur: 0, sizeModel: 'cover', get: (key, fallback) => config[key] ?? fallback };
        const stubs = {
            vscode: { window: { showErrorMessage: async text => notices.push(text),
                setStatusBarMessage: () => ({ dispose() {} }) }, commands: {}, ConfigurationTarget: { Global: 1 } },
            './FileDom': { FileDom: class {
                constructor(...args) { this.image = args[1]; this.requiresReload = false; domOptions.push(args); }
                async install() {
                    assert.equal(selections.at(-1), this.image, 'panel selection must be announced before expensive preparation starts');
                    if (behavior === 'throw') { throw Error('install failed'); }
                    if (behavior === 'pending') {
                        return new Promise((resolve, reject) => { resolve.reject = reject; pending.set(this.image, resolve); });
                    }
                    return behavior === 'success';
                }
                async clearBackground() { return true; }
            } },
            './global': { getContext: () => ({ globalState: {
                get: (key, fallback) => gs.get(key) ?? fallback,
                update: async (key, value) => gs.set(key, value)
            } }) },
            './windowBackground': { getPinnedImagePath: () => '', getWorkspaceKey: () => 'workspace', resolveCurrentImagePath: () => current,
                resolveCurrentOpacity: value => value, resolveCurrentBlur: value => value,
                setCurrentImagePath: async (value, options) => {
                    if (!options.shouldPersist || options.shouldPersist()) { saves.push(value); current = value; }
                } },
            './settingsStore': { getAppConfig: () => config }, './sourceMode': {}, './vsHelp': {}
        };
        const { PickList } = load('out/PickList.js', stubs, { setTimeout: () => 0 });
        await assert.rejects(PickList.applyBackgroundPath('bad.png', { silent: true }), /install failed/);
        assert.equal(domOptions.at(-1)[7], true);
        assert.equal(notices.length, 0);
        assert.deepEqual(saves, []);
        assert.equal(await PickList.applyBackgroundPath('bad.png'), false);
        assert.equal(notices.length, 1);
        behavior = 'failed';
        assert.equal(await PickList.applyBackgroundPath('bad.png'), false);
        assert.deepEqual(saves, []);
        behavior = 'success';
        assert.equal(await PickList.applyBackgroundPath('good.png'), true);
        assert.equal(current, 'good.png');
        assert.equal(await PickList.applyBackgroundPath(''), true);
        assert.equal(current, '');
        behavior = 'pending';
        const old = PickList.applyBackgroundPath('slow.png');
        await waitFor(() => pending.has('slow.png'));
        assert.equal(selection.getPendingBackgroundSelection('workspace'), 'slow.png');
        assert.equal(current, '', 'pending selection must not overwrite the actual background or history');
        const fresh = PickList.applyBackgroundPath('fresh.png');
        assert.equal(selection.getPendingBackgroundSelection('workspace'), 'fresh.png');
        await waitFor(() => pending.has('fresh.png'));
        pending.get('fresh.png')(true);
        assert.equal(await fresh, true);
        pending.get('slow.png')(true);
        assert.equal(await old, false);
        assert.equal(current, 'fresh.png');
        assert.ok(!saves.includes('slow.png'));
        assert.equal(selection.getPendingBackgroundSelection('workspace'), undefined);
        const older = PickList.applyBackgroundPath('older.png');
        await waitFor(() => pending.has('older.png'));
        const latest = PickList.applyBackgroundPath('latest.png');
        pending.get('older.png')(true);
        assert.equal(await older, false);
        assert.equal(selection.getPendingBackgroundSelection('workspace'), 'latest.png', 'stale completion cannot clear the latest loading state');
        await waitFor(() => pending.has('latest.png'));
        pending.get('latest.png')(true);
        assert.equal(await latest, true);
        const failed = PickList.applyBackgroundPath('failed.png');
        await waitFor(() => pending.has('failed.png'));
        assert.equal(selection.getPendingBackgroundSelection('workspace'), 'failed.png');
        pending.get('failed.png')(false);
        assert.equal(await failed, false);
        assert.equal(selection.getPendingBackgroundSelection('workspace'), undefined);
        assert.equal(current, 'latest.png', 'failed loading rolls the UI back to the successfully applied wallpaper');
        const closing = PickList.applyBackgroundPath('after-close.png');
        await waitFor(() => pending.has('after-close.png'));
        await new PickList(config).handleAction(7);
        assert.equal(selection.getPendingBackgroundSelection('workspace'), undefined);
        pending.get('after-close.png')(true);
        assert.equal(await closing, false);
        assert.equal(current, '', 'a cancelled request must never re-enable a closed background');
        const cancelled = PickList.applyBackgroundPath('cancelled.png');
        await waitFor(() => pending.has('cancelled.png'));
        const replacement = PickList.applyBackgroundPath('replacement.png');
        const noticeCount = notices.length;
        pending.get('cancelled.png').reject(Error('superseded preparation'));
        assert.equal(await cancelled, false);
        assert.equal(notices.length, noticeCount, 'superseding a slow request must not show an error popup');
        await waitFor(() => pending.has('replacement.png'));
        pending.get('replacement.png')(true);
        assert.equal(await replacement, true);
        subscription.dispose();
    });

    await test('settings synchronize, merge concurrent writes, and roll back on disk failure', async () => {
        const filename = path.join(process.env.WALLPAPER_STUDIO_DATA_DIR, 'settings.json');
        fs.mkdirSync(path.dirname(filename), { recursive: true });
        fs.writeFileSync(filename, JSON.stringify({ version: 3, seeded: true, opacity: 0.2, blur: 0 }));
        const A = load('out/settingsStore.js', { vscode: { EventEmitter: Emitter } });
        const B = load('out/settingsStore.js', { vscode: { EventEmitter: Emitter } });
        assert.equal(A.readSettings().opacity, 0.2);
        await B.getAppConfig().update('opacity', 0.6);
        let external = [];
        A.onDidChangeExternalSettings(keys => { external.push(...keys); });
        A.reloadExternalSettings();
        assert.equal(A.readSettings().opacity, 0.6);
        assert.ok(external.includes('opacity'));
        await Promise.all([A.getAppConfig().update('opacity', 0.4), B.getAppConfig().update('blur', 12)]);
        let disk = JSON.parse(fs.readFileSync(filename, 'utf8'));
        assert.equal(disk.opacity, 0.4);
        assert.equal(disk.blur, 12);
        assert.equal(disk.version, 3);
        assert.equal('seeded' in disk, false);
        assert.equal('forceHttpsUpgrade' in disk, false);
        await B.getAppConfig().update('targetFps', 144);
        A.reloadExternalSettings();
        assert.equal(A.readSettings().targetFps, 144);
        assert.ok(external.includes('targetFps'));
        await A.getAppConfig().update('targetFps', 1);
        assert.equal(A.readSettings().targetFps, 15);
        await A.getAppConfig().update('targetFps', Infinity);
        assert.equal(A.readSettings().targetFps, 15);
        const brokenFs = { ...fs, renameSync() { throw Object.assign(Error('disk failure'), { code: 'EPERM' }); } };
        const failed = load('out/settingsStore.js', { fs: brokenFs, vscode: { EventEmitter: Emitter },
            './atomicWrite': load('out/atomicWrite.js', { fs: brokenFs }) });
        assert.equal(failed.readSettings().opacity, 0.4);
        await assert.rejects(failed.getAppConfig().update('opacity', 0.7), /Failed to save/);
        assert.equal(failed.readSettings().opacity, 0.4);
        disk = JSON.parse(fs.readFileSync(filename, 'utf8'));
        assert.equal(disk.opacity, 0.4);
        assert.equal(fs.readdirSync(path.dirname(filename)).filter(name => name.endsWith('.tmp')).length, 0);
        const subscription = A.startSettingsSync();
        try {
            await new Promise(resolve => setTimeout(resolve, 80));
            const changed = new Promise((resolve, reject) => {
                const timer = setTimeout(() => reject(Error('settings watcher timed out')), 4000);
                const stop = A.onDidChangeExternalSettings(keys => {
                    if (keys.includes('blur')) { clearTimeout(timer); stop.dispose(); resolve(); }
                });
            });
            await B.getAppConfig().update('blur', 25);
            await changed;
            assert.equal(A.readSettings().blur, 25);
        } finally { subscription.dispose(); }
    });

    await test('runtime mutator executes once and failed atomic replacement preserves disk', async () => {
        const globals = { getContext: () => ({ globalState: { get: (key, fallback) => fallback } }) };
        const runtime = load('out/runtimeStore.js', { './global': globals });
        let calls = 0;
        assert.equal(await runtime.updateRuntimeState(state => { calls++; state.workspaceImages.test = 'good.png'; }), true);
        assert.equal(calls, 1);
        const runtimeFile = path.join(process.env.WALLPAPER_STUDIO_DATA_DIR, 'runtime.json');
        const oldRuntime = JSON.parse(fs.readFileSync(runtimeFile, 'utf8'));
        fs.writeFileSync(runtimeFile, JSON.stringify({ ...oldRuntime, windowOpacity: { old: 0.8 }, workspaceBlur: { old: 90 } }));
        await runtime.updateRuntimeState(() => {});
        const cleaned = JSON.parse(fs.readFileSync(runtimeFile, 'utf8'));
        assert.equal('windowOpacity' in cleaned, false); assert.equal('workspaceBlur' in cleaned, false);
        assert.equal(cleaned.workspaceImages.test, 'good.png');
        const brokenFs = { ...fs, renameSync() { throw Error('simulated rename failure'); } };
        const failed = load('out/runtimeStore.js', { './global': globals,
            './atomicWrite': load('out/atomicWrite.js', { fs: brokenFs }) });
        assert.equal(await failed.updateRuntimeState(state => { state.workspaceImages.test = 'bad.png'; }), false);
        assert.equal(runtime.readRuntimeState().workspaceImages.test, 'good.png');
    });

    await test('playlist race rejects stale results; previous stays in its source; refresh reads data', async () => {
        const pending = new Map(), cache = [], commands = [];
        const history = ['C:/local.png', 'C:/playlist/scene.pkg', 'C:/older.png'];
        const gs = { get: (key, fallback) => key === 'wallpaperStudioRecentImages' ? history
            : key === 'wallpaperStudioWallpaperUser' ? 'user' : fallback, update: async () => {} };
        const engine = { WALLPAPER_USER_KEY: 'wallpaperStudioWallpaperUser',
            readWallpaperPlaylistSelection: () => ({ user: 'user', names: ['1'], name: '1' }),
            clearWallpaperProjectCache() {}, forgetWallpaperPlaylist() {},
            readRemovedWallpapers: () => [], readWallpaperPlaylistAsync: key => new Promise(resolve => pending.set(key, resolve)),
            rememberWallpaperPlaylist: (config, removed, user, entries) => cache.push({ config, paths: entries.map(entry => entry.path) }) };
        const stubs = { fs: { existsSync: () => true }, vscode: { commands: { executeCommand: async (...args) => commands.push(args) } },
            './PickList': {}, './global': {}, './windowBackground': { resolveCurrentImagePath: () => history[0], getPreviousImagePath: () => history[2] },
            './settingsStore': { getAppConfig: () => ({ get: (key, fallback) => fallback }) },
            './sourceMode': { normalizeSourceMode: value => value, getCandidatesForMode: () => [history[0], history[2]] },
            './thumbnailStore': {}, './scenePreview': {}, './wallpaperEngine': engine, './runtimeStore': {} };
        const { StudioViewProvider } = load('out/StudioViewProvider.js', { ...stubs, './sharedLibrary': {} });
        const object = Object.create(StudioViewProvider.prototype);
        Object.assign(object, { ctx: { globalState: gs }, sourceMode: 'file', wallpaperSyncGeneration: 0,
            wallpaperConfigPath: 'old.json', wallpaperUser: 'user', pushWallpaperLoadingProgress() {}, pushState() {} });
        await object.handleMessage({ type: 'previousWallpaper' });
        assert.equal(commands[0][2], history[2]);
        const old = object.syncWallpaperPlaylist();
        object.wallpaperConfigPath = 'new.json';
        const fresh = object.syncWallpaperPlaylist(true);
        pending.get('new.json')([{ path: 'NEW.pkg' }]); await fresh;
        pending.get('old.json')([{ path: 'OLD.pkg' }]); await old;
        assert.equal(object.wallpaperEntries[0].path, 'NEW.pkg');
        assert.equal(cache.at(-1).config, 'new.json');
        assert.equal(cache.at(-1).paths[0], 'NEW.pkg');
        let syncs = 0, pushes = 0;
        object.syncWallpaperPlaylist = async force => { assert.equal(force, true); syncs++; };
        object.pushState = () => pushes++;
        object.folderCache = { stale: true };
        await object.refresh();
        assert.equal(syncs, 1); assert.equal(pushes, 1); assert.equal(object.folderCache, undefined);
    });

    await test('property debounce snapshots the original wallpaper and values', () => {
        const source = fs.readFileSync('webview/src/views/HomeTab.vue', 'utf8');
        const names = ['updateWallpaperProperty', 'onPropertySliderInput', 'onViewOffsetInput'];
        const code = names.map(name => source.match(new RegExp('function ' + name + '\\([^]*?\\n}'))[0]).join('\n');
        const ts = require('typescript'), timers = [], messages = [];
        const box = { config: { imagePath: 'A.pkg' }, bridge: { post: value => messages.push(value) },
            propertyTimers: new Map(), setTimeout: callback => (timers.push(callback), timers.length), clearTimeout() {},
            cameraPanX: { value: 20 }, cameraPanY: { value: 50 }, PAN_MIN: 0, PAN_MAX: 200,
            clampRange: (value, min, max) => Math.min(max, Math.max(min, value)), Date, xyDirtyUntil: 0, viewOffsetTimer: undefined };
        vm.runInNewContext(ts.transpileModule(code, { compilerOptions: { target: ts.ScriptTarget.ES2020 } }).outputText, box);
        const property = { key: 'speed', value: 9 };
        box.onPropertySliderInput(property); box.onViewOffsetInput();
        property.value = 2; box.config.imagePath = 'B.pkg'; box.cameraPanX.value = 100;
        timers.forEach(callback => callback());
        assert.equal(messages[0].path, 'A.pkg'); assert.equal(messages[0].type, 'setWallpaperProperties'); assert.equal(messages[0].properties.speed, 9);
        assert.equal(messages[1].path, 'A.pkg'); assert.equal(messages[1].properties.wallpaperstudio_pan_x, 20);
    });

    await test('media detection and image/video pan use the original local path', async () => {
        const engine = require('../out/wallpaperEngine');
        const gsMap = new Map();
        const gs = { get: (key, fallback) => gsMap.get(key) ?? fallback, update: async (key, value) => gsMap.set(key, value) };
        await engine.setWallpaperProperty(gs, 'C:/pics/a.png', 'wallpaperstudio_pan_x', 0);
        const { FileDom } = load('out/FileDom.js', {
            vscode: { env: { appRoot: 'C:/virtual', uiKind: 1 }, UIKind: { Desktop: 1, Web: 2 } },
            './global': { getContext: () => ({ globalState: gs }) }, './windowBackground': {}, './SudoPromptHelper': {}, './runtimeStore': { readRuntimeState: () => ({ workspacePaths: {} }) },
            './settingsStore': { SETTINGS_DIR: process.env.WALLPAPER_STUDIO_DATA_DIR }
        });
        const object = Object.create(FileDom.prototype);
        Object.assign(object, { imagePath: 'vscode-file://vscode-app/C:/pics/a.png', mediaSourcePath: 'C:/pics/a.png',
            imageOpacity: 0.2, sizeModel: 'cover', blur: 0, blendModel: 'lighten' });
        assert.match(object.getCss(), /background-position: 0% 50%/);
        object.isVideo = true;
        assert.match(object.getCss(), /"position":"0% 50%"/);
        const detect = require('../out/pathUtil').isVideoFile;
        for (const ext of require('../out/mediaTypes').VIDEO_EXTS) {
            assert.equal(detect('a' + ext), true);
            assert.equal(engine.classifyWallpaperPath('a' + ext), 'video');
        }
        const compare = load('out/pathComparison.js', {}, { process: { platform: 'linux' } });
        assert.notEqual(compare.normalizeComparablePath('/work/A'), compare.normalizeComparablePath('/work/a'));
    });

    await test('protected writes elevate only one file; silent writes never elevate', async () => {
        const commands = [];
        const { FileDom } = load('out/FileDom.js', {
            vscode: { env: { appRoot: 'C:/virtual', uiKind: 1 }, UIKind: { Desktop: 1, Web: 2 } },
            './global': {}, './windowBackground': {}, './settingsStore': { SETTINGS_DIR: process.env.WALLPAPER_STUDIO_DATA_DIR },
            'fs-extra': { writeFile: async () => { throw Object.assign(Error('denied'), { code: 'EPERM' }); } },
            './SudoPromptHelper': { SudoPromptHelper: { exec: async command => commands.push(command) } },
            './runtimeStore': { readRuntimeState: () => ({ workspacePaths: {} }) }
        });
        const object = Object.create(FileDom.prototype);
        object.silent = true;
        await assert.rejects(object.writeWithPermission('C:/virtual/one.css', 'css'), /denied/);
        assert.equal(commands.length, 0);
        object.silent = false;
        await object.writeWithPermission('C:/virtual/one.css', 'css');
        assert.equal(commands.length, 1);
        if (process.platform === 'win32') {
            const script = Buffer.from(commands[0].split(' ').at(-1), 'base64').toString('utf16le');
            assert.match(script, /Copy-Item -LiteralPath/);
            assert.ok(script.includes("-Destination 'C:/virtual/one.css'"));
            assert.ok(!/icacls|takeown|chmod/i.test(script));
        } else { assert.match(commands[0], /^cp -f /); }
    });

    await test('desktop scene uses a loopback capability and stores bytes only in user cache', async () => {
        const appRoot = path.join(process.env.WALLPAPER_STUDIO_DATA_DIR, 'protocol-app');
        const source = path.join(process.env.WALLPAPER_STUDIO_DATA_DIR, 'protocol-scene.pkg');
        const header = Buffer.alloc(12);
        header.writeUInt32LE(8, 0);
        header.write('PKGV0012', 4, 'ascii');
        fs.writeFileSync(source, header);
        const { FileDom } = load('out/FileDom.js', {
            vscode: {
                env: { appRoot, uiKind: 1 }, UIKind: { Desktop: 1, Web: 2 },
                Uri: { file: file => ({ with: () => ({ toString: () => 'vscode-file://vscode-app' + file.replace(/\\/g, '/') }) }) }
            },
            './global': { getContext: () => ({ extensionPath: path.resolve('.') }) },
            './windowBackground': {}, './SudoPromptHelper': {}, './runtimeStore': { readRuntimeState: () => ({ workspacePaths: {} }) },
            './settingsStore': { SETTINGS_DIR: process.env.WALLPAPER_STUDIO_DATA_DIR }
        });
        const object = Object.create(FileDom.prototype);
        object.wallpaperPkgSourcePath = source;
        let htmlPath;
        object.writeGeneratedTextFile = async file => { htmlPath = file; };
        await object.saveWallpaperSceneRuntimeContent();
        const assets = path.join(appRoot, 'out', 'vs', 'workbench', 'wallpaper-studio-assets');
        assert.ok(!fs.existsSync(assets), 'do not create package copies in the installation');
        assert.match(object.wallpaperSceneUrl, /^ws:\/\/127\.0\.0\.1:\d+\/[a-f0-9]{64}$/);
        const cache = path.join(process.env.WALLPAPER_STUDIO_DATA_DIR, 'scene-assets');
        const packageFile = fs.readdirSync(cache).find(name => name.endsWith('.pkg'));
        assert.deepEqual(fs.readFileSync(path.join(cache, packageFile)), header);
        assert.equal(path.dirname(htmlPath), path.dirname(assets));
        assert.ok(!fs.existsSync(path.join(assets, '.sources')), 'metadata must not require installation-directory writes');
        assert.ok(fs.existsSync(path.join(cache, 'index.json')));
        const oldUrl = object.wallpaperSceneUrl;
        fs.appendFileSync(source, Buffer.from('changed'));
        await object.saveWallpaperSceneRuntimeContent();
        assert.notEqual(object.wallpaperSceneUrl, oldUrl, 'changing the same source path must invalidate the renderer identity');
        require('../out/sceneTransport').disposeSceneTransport();
    });

    await test('code-server media uses inline images and forwarded read-only video capabilities', async () => {
        const root = path.join(process.env.WALLPAPER_STUDIO_DATA_DIR, 'server-app');
        const workbench = path.join(root, 'out/vs/code/browser/workbench');
        fs.mkdirSync(workbench, { recursive: true });
        fs.writeFileSync(path.join(workbench, 'workbench.js'), '');
        const forwarded = [];
        const { FileDom } = load('out/FileDom.js', {
            vscode: { env: { appRoot: root, appHost: 'web', uiKind: 2,
                asExternalUri: async uri => { forwarded.push(uri.value); return {
                    scheme: 'https', with: ({ scheme }) => ({ toString: () => scheme + '://forwarded.example/proxy/capability' })
                }; } }, UIKind: { Desktop: 1, Web: 2 }, Uri: { parse: value => ({ value }) } },
            './global': {}, './windowBackground': {}, './SudoPromptHelper': {}, './runtimeStore': { readRuntimeState: () => ({ workspacePaths: {} }) },
            './sceneTransport': { registerWallpaperAsset: async (_key, read) => {
                assert.equal((await read()).toString(), 'test media'); return 'ws://127.0.0.1:3456/capability';
            } }
        });
        const object = Object.create(FileDom.prototype);
        const image = path.join(root, 'test.png'), video = path.join(root, 'test.mp4');
        fs.writeFileSync(image, 'test media'); fs.writeFileSync(video, 'test media');
        object.isVideo = false;
        assert.match(await object.prepareCodeServerAsset(image), /^data:image\/png;base64,/);
        object.isVideo = true;
        assert.match(await object.prepareCodeServerAsset(video), /^wss:\/\/forwarded\.example\/proxy\/capability\?mime=video%2Fmp4$/);
        assert.deepEqual(forwarded, ['http://127.0.0.1:3456/capability']);
        assert.ok(!fs.existsSync(path.join(workbench, 'wallpaper-studio-assets')));
    });

    await test('remote window UI extension keeps local scene WebSocket and cacheKey without remote port forwarding', async () => {
        const root = path.join(process.env.WALLPAPER_STUDIO_DATA_DIR, 'remote-desktop-app');
        const workbench = path.join(root, 'out/vs/workbench');
        fs.mkdirSync(workbench, { recursive: true });
        fs.writeFileSync(path.join(workbench, 'workbench.desktop.main.js'), '');
        const makeCase = extensionKind => {
            const forwarded = [];
            const { FileDom } = load('out/FileDom.js', {
                vscode: {
                    env: {
                        appRoot: root,
                        appHost: 'desktop',
                        uiKind: 1,
                        remoteName: 'ssh-remote',
                        asExternalUri: async uri => {
                            forwarded.push(uri.value);
                            return {
                                scheme: 'http',
                                with: ({ scheme }) => ({ toString: () => scheme + '://127.0.0.1:59999/forwarded' })
                            };
                        }
                    },
                    UIKind: { Desktop: 1, Web: 2 },
                    ExtensionKind: { UI: 1, Workspace: 2 },
                    Uri: { parse: value => ({ value }) }
                },
                './global': {
                    getContext: () => ({
                        extension: { extensionKind },
                        globalState: { get: () => ({}) }
                    })
                },
                './windowBackground': {},
                './SudoPromptHelper': {},
                './runtimeStore': { readRuntimeState: () => ({ workspacePaths: {} }) }
            });
            const object = Object.create(FileDom.prototype);
            object.isWallpaperPkg = true;
            object.imagePath = 'scene.pkg';
            object.wallpaperPkgSourcePath = 'scene.pkg';
            object.wallpaperSceneUrl = 'ws://127.0.0.1:43210/capability';
            object.receiptUrl = 'ws://127.0.0.1:43210/receipt';
            object.sceneCacheKey = 'a'.repeat(64);
            object.imageOpacity = 0.5;
            object.blur = 0;
            object.blendModel = '';
            object.sizeModel = 'cover';
            object.workConfig = { get: (_k, d) => d };
            return { object, forwarded };
        };

        const uiHost = makeCase(1);
        assert.equal(await uiHost.object.externalAssetUrl('ws://127.0.0.1:43210/capability'), 'ws://127.0.0.1:43210/capability');
        assert.deepEqual(uiHost.forwarded, [], 'UI extension in remote window must not forward local WebSocket via asExternalUri');
        assert.ok(uiHost.object.getMediaCss().includes(`"cacheKey":"${'a'.repeat(64)}"`), 'UI extension keeps local scene startup cacheKey');

        const workspaceHost = makeCase(2);
        assert.equal(await workspaceHost.object.externalAssetUrl('ws://127.0.0.1:43210/capability'), 'ws://127.0.0.1:59999/forwarded');
        assert.deepEqual(workspaceHost.forwarded, ['http://127.0.0.1:43210/capability']);
        assert.ok(!workspaceHost.object.getMediaCss().includes('"cacheKey"'), 'remote workspace extension disables local IndexedDB cacheKey');
    });

    await test('unchanged scene package is reused without rewriting the cached copy', async () => {
        const { copyWallpaperScenePackage } = require('../out/wallpaperScene');
        const source = path.join(process.env.WALLPAPER_STUDIO_DATA_DIR, 'sample.pkg');
        const assets = path.join(process.env.WALLPAPER_STUDIO_DATA_DIR, 'assets');
        fs.writeFileSync(source, 'sample package');
        const target = await copyWallpaperScenePackage(source, assets);
        fs.utimesSync(target, new Date(100000), new Date(100000));
        const before = fs.statSync(target).mtimeMs;
        assert.equal(await copyWallpaperScenePackage(source, assets), target);
        assert.equal(fs.statSync(target).mtimeMs, before);
        fs.writeFileSync(source, 'changed sample package');
        assert.notEqual(await copyWallpaperScenePackage(source, assets), target);
    });

    await test('concurrent thumbnail batches preserve both windows indexes', async () => {
        const { ThumbnailStore } = require('../out/thumbnailStore');
        const root = path.join(process.env.WALLPAPER_STUDIO_DATA_DIR, 'thumbs');
        const A = new ThumbnailStore(root), B = new ThumbnailStore(root);
        await Promise.all([A.setMany([['a', 'data:image/jpeg;base64,YQ=='], ['b', 'data:image/jpeg;base64,Yg==']]),
            B.setMany([['c', 'data:image/jpeg;base64,Yw==']])]);
        const restored = await new ThumbnailStore(root).snapshot();
        assert.deepEqual(Object.keys(restored).sort(), ['a', 'b', 'c']);
    });

    await test('workbench runtime detaches pointerleave from documentElement and clears intervals with clearInterval', () => {
        const { createWorkbenchRuntime } = require('../out/workbenchRuntime');
        const code = createWorkbenchRuntime({
            escapedDesktopUrl: 'file:///background.css', webCssPath: '', cssFileName: 'background.css',
            workbenchJsName: 'workbench.js', relativePlaceholder: '__ROOT__',
            bootstrapCssFileName: 'bootstrap.css', perWindowBackground: true, sharedCssToken: 'shared'
        });
        const attachFn = code.match(/function attachScenePointer\([\s\S]*?\n            \}/)[0];
        const detachFn = code.match(/function detachScenePointer\([\s\S]*?\n            \}/)[0];
        const rootEvents = new Set(), winEvents = new Set();
        const root = {
            addEventListener: type => rootEvents.add(type),
            removeEventListener: type => rootEvents.delete(type)
        };
        const targetWindow = {
            document: { documentElement: root },
            addEventListener: type => winEvents.add(type),
            removeEventListener: type => winEvents.delete(type)
        };
        const box = { queueScenePointer() {} };
        vm.runInNewContext(attachFn + '\n' + detachFn, box);
        const state = {};
        box.attachScenePointer(targetWindow, state);
        assert.ok(rootEvents.has('mouseleave') && rootEvents.has('pointerleave'));
        box.detachScenePointer(targetWindow, state);
        assert.equal(rootEvents.size, 0, 'both mouseleave and pointerleave must detach from documentElement');
        assert.equal(winEvents.size, 0, 'window pointer listeners must detach cleanly');
        assert.ok(code.includes('this.intervals.forEach(id => clearInterval(id))'), 'dispose clears intervals with clearInterval');
    });

    await test('useStore revision tracking suppresses stale echoes and unlocks on matching ackRevision', () => {
        const ts = require('typescript');
        const source = fs.readFileSync('webview/src/composables/useStore.ts', 'utf8');
        const compiled = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 } }).outputText;
        const mod = { exports: {} };
        vm.runInNewContext(compiled, {
            module: mod,
            exports: mod.exports,
            require: name => {
                if (name === 'vue') { return { reactive: value => value }; }
                if (name === './useBridge') { return { useBridge: () => ({ getState: () => ({}), patchState() {} }) }; }
                throw Error(name);
            }
        });
        const store = mod.exports;
        store.config.opacity = 0.65;
        const rev = store.nextRevision('config', 'opacity');
        store.applyState({ config: { opacity: 0.2 } }, rev - 1);
        assert.equal(store.config.opacity, 0.65, 'stale host echo must not overwrite in-flight revision');
        store.applyState({ config: { opacity: 0.7 } }, rev);
        assert.equal(store.config.opacity, 0.7, 'acknowledged revision immediately allows host updates');
    });
    console.log(`Review regressions: ${failures} failed.`);
    process.exitCode = failures ? 1 : 0;
}
main().catch(error => { console.error(error); process.exitCode = 1; }).finally(() => require('../out/sceneTransport').disposeSceneTransport());
