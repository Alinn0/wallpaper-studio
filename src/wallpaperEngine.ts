import * as fs from 'fs';
import { mutateState } from './stateMutation';
import * as os from 'os';
import * as path from 'path';
import { VIDEO_EXTS } from './mediaTypes';
import { normalizeComparablePath } from './pathComparison';
import { fileStatSignature } from './jsonFileStore';
import { playlistSnapshotKey, readPlaylistSnapshot, writePlaylistSnapshot, playlistDependencies, playlistSnapshotGeneration } from './playlistSnapshot';
import {
    WALLPAPER_PROPERTIES_KEY,
    WALLPAPER_REMOVED_KEY
} from './storageKeys';
export {
    WALLPAPER_CONFIG_KEY,
    WALLPAPER_PLAYLIST_KEY,
    WALLPAPER_PROPERTIES_KEY,
    WALLPAPER_REMOVED_KEY,
    WALLPAPER_USER_KEY
} from './storageKeys';
import { WallpaperEntry, WallpaperProperty } from './wallpaperTypes';
export { WallpaperEntry, WallpaperProperty } from './wallpaperTypes';

export const DEFAULT_WALLPAPER_CONFIG =
    'E:\\Games\\Steam\\steamapps\\common\\wallpaper_engine\\config.json';
const REMOVED_KEY = WALLPAPER_REMOVED_KEY;
const PROPERTIES_KEY = WALLPAPER_PROPERTIES_KEY;
/** 未登录 / 默认用户节点，例如 defaultuser100000。 */
const DEFAULT_USER_PATTERN = /^defaultuser\d*$/i;

function normalize(value: string): string {
    return normalizeComparablePath(value);
}

function readJson(filePath: string): any {
    return JSON.parse(fs.readFileSync(filePath, 'utf8').replace(/^\uFEFF/, ''));
}

/** config.json 按文件 stat 签名缓存，避免同一次同步或随机换图重复读取并解析数 MB 的配置。 */
interface CachedConfigJson {
    signature: string;
    data: any;
}
const configJsonCache = new Map<string, CachedConfigJson>(); // 缓存已解析的 config.json，键为绝对路径
const CONFIG_CACHE_LIMIT = 8; // 限制 config.json 内存缓存条目上限，防止多路径测试无限增长

/**
 * 读取并解析 Wallpaper Engine 的 config.json，文件签名未变时直接复用内存缓存。
 *
 * @param configPath config.json 的本地路径
 * @returns 解析后的配置 JSON 对象
 */
function readConfigJson(configPath: string): any {
    const resolved = path.resolve(configPath); // 归一化路径作为缓存键
    const signature = fileStatSignature(fs.statSync(resolved), true); // 读取文件大小与时间戳签名
    const cached = configJsonCache.get(resolved); // 查找内存中的解析缓存
    if (cached && cached.signature === signature) { return cached.data; } // 签名未变时直接复用解析结果
    const data = readJson(resolved); // 签名变化或首次读取时从磁盘解析
    if (configJsonCache.size >= CONFIG_CACHE_LIMIT) { configJsonCache.clear(); } // 超过上限时清空旧缓存避免内存膨胀
    configJsonCache.set(resolved, { signature, data }); // 写入最新签名与解析结果
    return data; // 返回配置对象
}

/**
 * 按移除名单重新计算播放列表条目的活跃状态，不触发任何磁盘读取。
 *
 * @param entries 已解析的播放列表条目
 * @param removed 用户在插件内排除的壁纸路径列表
 * @returns 更新 active 标记后的新条目数组
 */
export function applyRemovedWallpapers(entries: WallpaperEntry[], removed: string[] = []): WallpaperEntry[] {
    const removedKeys = new Set(removed.map(normalize)); // 归一化移除路径便于 O(1) 查找
    return entries.map(entry => {
        const active = !removedKeys.has(normalize(entry.path)); // 判断当前条目是否未被排除
        return entry.active === active ? entry : { ...entry, active }; // 状态未变时复用原对象引用
    });
}

/**
 * config.json 顶层的用户节点名（壁纸引擎账号名）。
 * `?installdirectory` 这类以 `?` 开头的键是元数据，不是用户。
 */
function listWallpaperUsers(root: any): string[] {
    return Object.keys(root || {}).filter(key => !key.startsWith('?'));
}

interface SavedWallpaperPlaylist {
    name: string;
    items: unknown[];
}

function savedPlaylists(root: any, user: string): SavedWallpaperPlaylist[] {
    const lists: unknown = root?.[user]?.general?.playlists;
    if (!Array.isArray(lists)) { return []; }
    return lists.filter((list): list is SavedWallpaperPlaylist =>
        typeof list?.name === 'string' && !!list.name.trim() && Array.isArray(list.items));
}

function readUserPlaylist(root: any, user: string, name?: string): string[] {
    const lists = savedPlaylists(root, user);
    const selected = name === undefined ? lists[0] : lists.find(list => list.name === name);
    return (selected?.items || []).filter((item): item is string =>
        typeof item === 'string' && !!item.trim()).map(item => item.trim());
}

export function readWallpaperPlaylistSelection(configPath: string, storedUser = '', preferred = '') {
    const root = readConfigJson(configPath); // 复用按签名缓存的 config.json 解析结果
    return selectWallpaperPlaylist(root, configPath, storedUser, preferred); // 判定当前用户与播放列表选择
}

function selectWallpaperPlaylist(root: any, configPath: string, storedUser: string, preferred: string) {
    const user = findActiveWallpaperUser(root, configPath, storedUser)?.user || '';
    const names = [...new Set(savedPlaylists(root, user).map(list => list.name))];
    return { user, names, name: names.includes(preferred) ? preferred : (names[0] || '') };
}

/** Seed webview permissions from playlist paths only; do not scan project metadata. */
export function readWallpaperResourceDirectories(configPath: string, storedUser = '', preferred = ''): string[] {
    try {
        const root = readConfigJson(configPath); // 复用按签名缓存的 config.json 解析结果
        const { user, name } = selectWallpaperPlaylist(root, configPath, storedUser, preferred);
        if (!name) { return []; }
        return [...new Set(readUserPlaylist(root, user, name).map(value => {
            const resolved = path.resolve(path.dirname(configPath), value);
            // New subscriptions in the selected Wallpaper Engine workshop must
            // not force the already-open Studio page to reload its permissions.
            const workshop = /^(.*[\\/]workshop[\\/]content[\\/]431960)(?:[\\/]|$)/i.exec(resolved);
            return workshop ? workshop[1] : path.dirname(resolved);
        }))];
    } catch { return []; }
}

/**
 * 从 Steam 的 loginusers.vdf 里取用户昵称，用作匹配壁纸引擎账号名的补充线索。
 * 壁纸引擎账号名通常是 Steam 昵称，但也可能被改成任意名字，所以只当候选之一。
 */
function readSteamPersonaNames(configPath: string): string[] {
    try {
        // <steam>/steamapps/common/wallpaper_engine/config.json → <steam>
        const steamRoot = path.resolve(path.dirname(configPath), '..', '..', '..');
        const vdfPath = path.join(steamRoot, 'config', 'loginusers.vdf');
        if (!fs.existsSync(vdfPath)) { return []; }
        const text = fs.readFileSync(vdfPath, 'utf8');
        const names: string[] = [];
        const pattern = /"(?:PersonaName|AccountName)"\s+"([^"]+)"/g;
        let match: RegExpExecArray | null;
        while ((match = pattern.exec(text)) !== null) {
            if (match[1] && match[1].trim()) { names.push(match[1].trim()); }
        }
        return names;
    } catch {
        return [];
    }
}

export interface ActiveWallpaperUser {
    user: string;
    /** 判定依据，仅用于日志排查。 */
    source: 'stored' | 'os' | 'steam' | 'playlist' | 'first';
}

export function getWallpaperUsers(configPath: string): string[] {
    try {
        return listWallpaperUsers(readConfigJson(configPath)); // 复用按签名缓存的 config.json 解析结果
    } catch {
        return [];
    }
}

/**
 * 判定「当前正在运行的用户」。
 *
 * config.json 里没有显式标记谁在使用，只能按可信度依次探测：
 * 1. 上次记住的用户（跨启动保持一致，避免用户名不变时来回跳）；
 * 2. 当前 Windows 登录名（壁纸引擎默认用它当账号名）；
 * 3. Steam 登录昵称 / 账号名；
 * 4. 唯一一个播放列表非空且不是 defaultuser 的节点；
 * 5. 第一个真实用户节点。
 */
export function resolveActiveWallpaperUser(
    configPath: string,
    stored?: string
): ActiveWallpaperUser | undefined {
    let root: any;
    try {
        root = readConfigJson(configPath); // 复用按签名缓存的 config.json 解析结果
    } catch {
        return undefined;
    }
    return findActiveWallpaperUser(root, configPath, stored);
}

function findActiveWallpaperUser(root: any, configPath: string, stored?: string): ActiveWallpaperUser | undefined {
    const users = listWallpaperUsers(root);
    if (!users.length) { return undefined; }
    const find = (name: string): string => {
        const target = (name || '').trim().toLowerCase();
        if (!target) { return ''; }
        return users.find(user => user.toLowerCase() === target) || '';
    };

    if (stored) {
        const hit = find(stored);
        // 记住的如果是 defaultuser 说明上次判错了，不要继续沿用。
        if (hit && !DEFAULT_USER_PATTERN.test(hit)) { return { user: hit, source: 'stored' }; }
    }

    const osUser = find(os.userInfo().username);
    if (osUser) { return { user: osUser, source: 'os' }; }

    for (const name of readSteamPersonaNames(configPath)) {
        const hit = find(name);
        if (hit) { return { user: hit, source: 'steam' }; }
    }

    const realUsers = users.filter(user => !DEFAULT_USER_PATTERN.test(user));
    const owner = realUsers.find(user => savedPlaylists(root, user).length > 0);
    if (owner) { return { user: owner, source: 'playlist' }; }
    if (realUsers.length) { return { user: realUsers[0], source: 'first' }; }
    return undefined;
}

export function resolveWallpaperMediaPath(value: string): string {
    const resolved = path.normalize(value);
    try {
        if (fs.existsSync(resolved) && fs.statSync(resolved).isDirectory()) {
            const scene = path.join(resolved, 'scene.pkg');
            if (fs.existsSync(scene) && fs.statSync(scene).isFile()) { return scene; }
        }
        const base = path.basename(resolved).toLowerCase();
        if ((base === 'project.json' || base === 'scene.json') && fs.existsSync(path.join(path.dirname(resolved), 'scene.pkg'))) {
            return path.join(path.dirname(resolved), 'scene.pkg');
        }
    } catch {
        // Keep the original path so the normal renderer can report its error.
    }
    return resolved;
}

function resolvePackagePath(value: string, configPath: string, root: any): string {
    const candidates = [value];
    if (!path.isAbsolute(value)) {
        candidates.push(path.resolve(path.dirname(configPath), value));
        const installDirectory = typeof root?.['?installdirectory'] === 'string'
            ? root['?installdirectory']
            : '';
        if (installDirectory) { candidates.push(path.resolve(installDirectory, value)); }
    }
    for (const candidate of candidates) {
        try {
            const resolved = resolveWallpaperMediaPath(candidate);
            if (fs.existsSync(resolved) && fs.statSync(resolved).isFile()) {
                return resolved;
            }
        } catch {
            // Ignore malformed or inaccessible playlist entries and continue.
        }
    }
    return path.normalize(value);
}

interface ProjectInfo {
    title: string;
    /** Actual project title, without the directory-name fallback used by gallery entries. */
    projectTitle?: string;
    description: string;
    preview: string;
    properties: WallpaperProperty[];
    /** project.json 的 `type`：scene / video / web / application … */
    projectType: string;
    /** project.json 的 `file`：真正的媒体/入口文件名。 */
    entryFile: string;
}

/** 支持在扩展里渲染的壁纸种类。其余（web / application / 未知）在导入时会被排除。 */
export type WallpaperKind = 'scene' | 'video' | 'web' | 'application' | 'other';

const VIDEO_EXTENSIONS = VIDEO_EXTS;

/**
 * 判定一张壁纸属于哪种类型。
 *
 * 优先级：实际文件扩展名 → project.json 的 `type`。
 * 场景包一律按 scene 处理（包括 `scene.json` 已被解析成 `scene.pkg` 的情况）；
 * `.html` / `type: web` / `type: application` 属于本扩展渲染不了的类型。
 */
export function classifyWallpaperPath(filePath: string): WallpaperKind {
    const lower = filePath.toLowerCase().split('?')[0];
    const ext = path.extname(lower);
    if (ext === '.pkg') { return 'scene'; }
    if (ext === '.html' || ext === '.htm') { return 'web'; }
    if (VIDEO_EXTENSIONS.includes(ext)) { return 'video'; }
    const project = getProjectInfo(filePath);
    const type = project.projectType.toLowerCase();
    if (type === 'web') { return 'web'; }
    if (type === 'application') { return 'application'; }
    if (type === 'video') { return 'video'; }
    if (type === 'scene') {
        // type=scene 但入口不是 pkg：只有同目录真的存在 scene.pkg 才算场景包。
        return resolveWallpaperMediaPath(filePath).toLowerCase().endsWith('.pkg') ? 'scene' : 'other';
    }
    return 'other';
}

/** 本扩展能渲染的壁纸（场景包 / 视频）。 */
export function isSupportedWallpaperKind(kind: WallpaperKind): boolean {
    return kind === 'scene' || kind === 'video';
}

/** project.json 统一解析缓存（含元数据与引擎声明），避免重复 stat/read/JSON.parse。 */
interface CachedProjectJson {
    signature: string;
    info: ProjectInfo;
    declaration?: WallpaperProjectDeclaration;
}
const projectJsonCache = new Map<string, CachedProjectJson>();
const PROJECT_CACHE_LIMIT = 400;

/** 项目属性的 `text` 里允许出现 `<small>` 之类的内联标记，统一去掉再展示。 */
function stripMarkup(value: string): string {
    return value
        .replace(/<[^>]*>/g, '')
        .replace(/&nbsp;/g, ' ')
        .replace(/\s+/g, ' ')
        .trim();
}

/**
 * Wallpaper Engine 的属性类型和 Web 控件的对应关系：
 *   text          章节分隔标题（不可编辑）
 *   group         分组标题（不可编辑）
 *   label         纯说明文字（不可编辑）
 *   usershortcut  用户快捷方式（文件路径输入）
 *   scenetexture  用户贴图（文件路径输入）
 * `Text` 等大小写变体统一按小写处理。
 */
function normalizePropertyType(rawType: unknown): string {
    const type = typeof rawType === 'string' ? rawType.toLowerCase() : 'textinput';
    switch (type) {
        case 'bool':
        case 'color':
        case 'combo':
        case 'slider':
        case 'textinput':
            return type;
        case 'text':
            return 'header';
        case 'group':
            return 'group';
        case 'label':
            return 'label';
        case 'usershortcut':
        case 'scenetexture':
            return 'file';
        default:
            return 'textinput';
    }
}

/** `ui_browse_properties_scheme_color` 是工坊页面用的提示字段，不是可配置项。 */
function isHiddenProperty(key: string, text: string): boolean {
    return /schemecolor$/i.test(key) || /^ui_/i.test(text);
}

function readProjectProperties(project: any): WallpaperProperty[] {
    const raw = project?.general?.properties;
    if (!raw || typeof raw !== 'object') { return []; }
    const entries = Object.entries(raw as Record<string, any>)
        .filter(([, value]) => value && typeof value === 'object')
        .map(([key, value], index) => ({
            key,
            value,
            // WE 用 order 排序；缺失时退化成 index，再退化成声明顺序。
            rank: Number.isFinite(Number(value.order))
                ? Number(value.order)
                : Number.isFinite(Number(value.index)) ? Number(value.index) : 1000 + index
        }))
        .sort((a, b) => a.rank - b.rank);

    const properties: WallpaperProperty[] = [];
    for (const { key, value } of entries) {
        const text = stripMarkup(typeof value.text === 'string' ? value.text : key);
        if (isHiddenProperty(key, text)) { continue; }
        let type = normalizePropertyType(value.type);
        const options = Array.isArray(value.options)
            ? value.options
                .filter((option: any) => option && typeof option === 'object')
                .map((option: any) => ({
                    label: stripMarkup(String(option.label ?? option.value ?? '')),
                    value: String(option.value ?? option.label ?? '')
                }))
            : undefined;
        if (type === 'combo' && !options?.length) { type = 'textinput'; }
        properties.push({
            key,
            type,
            text: text || key,
            value: value.value,
            min: typeof value.min === 'number' ? value.min : undefined,
            max: typeof value.max === 'number' ? value.max : undefined,
            step: typeof value.step === 'number' ? value.step : undefined,
            options
        });
    }
    return properties;
}

/** 交给渲染引擎的 project.json 声明（WebWallGL 靠它把属性值绑定回 scene.json）。 */
export interface WallpaperProjectDeclaration {
    type: 'scene';
    file: string;
    title?: string;
    general: { properties: Record<string, Record<string, unknown>> };
}

/** 声明里保留的字段，与 WebWallGL 的 DECL_FIELDS 对齐。 */
const DECLARATION_FIELDS = [
    'text', 'min', 'max', 'step', 'precision', 'fraction', 'options', 'order', 'index', 'condition'
] as const;

/**
 * 清空项目元数据缓存，让下一次读取真正回盘。
 *
 * 「重新读取配置」按钮要看到用户刚改过的 project.json（标题、类型、属性、
 * 入口文件），直接清空缓存保证读到磁盘上的当前内容。
 */
export function clearWallpaperProjectCache(): void {
    projectJsonCache.clear(); // 清空 project.json 元数据缓存
    configJsonCache.clear(); // 清空 config.json 解析缓存，确保手动重新读取一定回盘
}

function buildProjectDeclaration(project: any): WallpaperProjectDeclaration | undefined {
    const raw = project?.general?.properties;
    if (!raw || typeof raw !== 'object') { return undefined; }
    const properties: Record<string, Record<string, unknown>> = {};
    for (const [name, value] of Object.entries(raw as Record<string, any>)) {
        if (!value || typeof value !== 'object') { continue; }
        const entry: Record<string, unknown> = {};
        const type = typeof value.type === 'string' ? value.type.trim().toLowerCase() : '';
        if (!type) { continue; }
        entry.type = type;
        if (value.value !== undefined) { entry.value = value.value; }
        for (const field of DECLARATION_FIELDS) {
            const fieldValue = value[field];
            if (fieldValue === undefined) { continue; }
            if (field === 'options') {
                if (!Array.isArray(fieldValue)) { continue; }
                const options = fieldValue
                    .filter((option: any) => option && typeof option === 'object')
                    .map((option: any) => ({
                        label: String(option.label ?? option.value ?? ''),
                        value: String(option.value ?? option.label ?? '')
                    }));
                if (options.length) { entry.options = options; }
            } else if (typeof fieldValue === 'number' && Number.isFinite(fieldValue)) {
                entry[field] = fieldValue;
            } else if (typeof fieldValue === 'string' && fieldValue.trim()) {
                entry[field] = fieldValue.trim().slice(0, 500);
            }
        }
        properties[name] = entry;
    }
    if (!Object.keys(properties).length) { return undefined; }
    // `file` 必须是松散工程入口（.json）；指向 .pkg 时按 scene.json 处理，
    // 与参考实现的归一化一致，否则引擎会走错误的资源装配分支。
    const rawFile = typeof project.file === 'string' ? project.file.trim() : '';
    const file = /\.json$/i.test(rawFile) ? rawFile.replace(/^\.?\//, '') : 'scene.json';
    const title = typeof project.title === 'string' && project.title.trim()
        ? stripMarkup(project.title)
        : undefined;
    return {
        type: 'scene',
        file,
        ...(title ? { title } : {}),
        general: { properties }
    };
}

function loadProjectJsonRecord(packagePath: string): CachedProjectJson | undefined {
    const directory = path.dirname(packagePath);
    const projectPath = path.join(directory, 'project.json');
    try {
        const signature = fileStatSignature(fs.statSync(projectPath));
        const cached = projectJsonCache.get(projectPath);
        if (cached && cached.signature === signature) { return cached; }
        const project = readJson(projectPath);
        const previewName = typeof project.preview === 'string' ? project.preview : 'preview.jpg';
        const projectTitle = typeof project.title === 'string' ? stripMarkup(project.title) : '';
        const info: ProjectInfo = {
            title: projectTitle || path.basename(directory),
            projectTitle,
            description: typeof project.description === 'string' ? project.description : '',
            preview: path.join(directory, previewName),
            properties: readProjectProperties(project),
            projectType: typeof project.type === 'string' ? project.type.trim() : '',
            entryFile: typeof project.file === 'string' ? project.file.trim() : ''
        };
        const record: CachedProjectJson = {
            signature,
            info,
            declaration: buildProjectDeclaration(project)
        };
        if (projectJsonCache.size >= PROJECT_CACHE_LIMIT) {
            const oldest = projectJsonCache.keys().next().value;
            if (oldest) { projectJsonCache.delete(oldest); }
        }
        projectJsonCache.set(projectPath, record);
        return record;
    } catch {
        return undefined;
    }
}

/**
 * 把 project.json 的 `general.properties` 原样整理成引擎可用的声明。
 *
 * 这一步是实时更新的关键：WebWallGL 的 `parseScene()` 用 `project.general.properties`
 * 建立属性表，`setProperties()` 推来的值只有在属性表里存在声明时才会写回
 * scene.json 的 `{user: ...}` 绑定。只给 `{type:'scene', file:'scene.json'}`
 * 时属性表为空，值只会进脚本环境，画面完全不变。
 */
export function getWallpaperProjectDeclaration(filePath: string): WallpaperProjectDeclaration | undefined {
    if (!filePath || /^(https?|data):/i.test(filePath)) { return undefined; }
    return loadProjectJsonRecord(resolveWallpaperMediaPath(filePath))?.declaration;
}

function getProjectInfo(packagePath: string): ProjectInfo {
    const cached = loadProjectJsonRecord(packagePath);
    if (cached) { return cached.info; }
    const directory = path.dirname(packagePath);
    return { title: path.basename(directory), description: '', preview: path.join(directory, 'preview.jpg'), properties: [], projectType: '', entryFile: '' };
}

/** Read just the current project's cached metadata, without loading the playlist. */
export function getWallpaperProjectTitle(filePath: string): string {
    if (!filePath || /^(https?|data):/i.test(filePath)) { return ''; }
    return getProjectInfo(resolveWallpaperMediaPath(filePath)).projectTitle || '';
}

/** Current artwork lookup reuses metadata without scanning the playlist. */
export function getWallpaperProjectPreview(filePath: string): string {
    if (!filePath || /^(https?|data):/i.test(filePath)) { return ''; }
    const preview = getProjectInfo(resolveWallpaperMediaPath(filePath)).preview;
    return /\.(gif|jpe?g|png|webp)$/i.test(preview) && fs.existsSync(preview) ? preview : '';
}

export function getWallpaperProjectProperties(filePath: string): WallpaperProperty[] {
    if (!filePath || /^(https?|data):/i.test(filePath)) { return []; }
    return getProjectInfo(resolveWallpaperMediaPath(filePath)).properties;
}

export function getWallpaperConfigPath(value?: string): string {
    return value || DEFAULT_WALLPAPER_CONFIG;
}

export function hasWallpaperConfig(configPath?: string): boolean {
    return !!configPath && fs.existsSync(configPath);
}

function resolvePlaylistItemEntry(wallpaperPath: string, removedKeys: Set<string>): WallpaperEntry | undefined {
    const kind = classifyWallpaperPath(wallpaperPath);
    // 只保留扩展能渲染的类型：场景包与视频。
    // 网页壁纸（type=web / .html）和应用程序壁纸（type=application）一律不导入，
    // 否则列表里会出现点了没反应、或者只能显示项目预览图的条目。
    if (!isSupportedWallpaperKind(kind)) { return undefined; }
    const info = getProjectInfo(wallpaperPath);
    // 视频条目如果配置里给的是 project.json / 目录，用 project.file 指回真实媒体文件。
    let mediaPath = wallpaperPath;
    if (kind === 'video' && !VIDEO_EXTENSIONS.includes(path.extname(mediaPath).toLowerCase())) {
        const candidate = info.entryFile
            ? path.join(path.dirname(mediaPath), info.entryFile)
            : '';
        if (candidate && fs.existsSync(candidate)) { mediaPath = candidate; }
    }
    return {
        path: mediaPath,
        title: info.title,
        description: info.description,
        preview: fs.existsSync(info.preview) ? info.preview : '',
        sceneSource: kind === 'scene' ? mediaPath : '',
        active: !removedKeys.has(normalize(mediaPath)),
        properties: info.properties
    };
}

function dedupeWallpaperEntries(entries: WallpaperEntry[]): WallpaperEntry[] {
    const seen = new Set<string>();
    return entries.filter(entry => {
        const key = normalize(entry.path);
        if (seen.has(key)) { return false; }
        seen.add(key);
        return true;
    });
}

function resolvePlaylistPaths(configPath: string, user?: string, playlistName?: string): string[] {
    const root = readConfigJson(configPath); // 复用按签名缓存的 config.json 解析结果
    const owner = user ?? findActiveWallpaperUser(root, configPath)?.user ?? ''; // 确定目标账号名
    return readUserPlaylist(root, owner, playlistName) // 读取指定播放列表条目
        .map(item => resolvePackagePath(item, configPath, root)); // 解析为本地媒体路径
}

/**
 * 读取播放列表。
 *
 * @param user 指定后只读该用户节点的播放列表（当前正在运行的用户）。
 *             不传时自动识别 Wallpaper Engine 用户。
 */
export function readWallpaperPlaylist(
    configPath: string,
    removed: string[] = [],
    user?: string,
    onProgress?: (loaded: number, total: number) => void,
    playlistName?: string
): WallpaperEntry[] {
    const removedKeys = new Set(removed.map(normalize));
    const paths = resolvePlaylistPaths(configPath, user, playlistName);
    onProgress?.(0, paths.length);
    const entries: WallpaperEntry[] = [];
    for (const [index, wallpaperPath] of paths.entries()) {
        onProgress?.(index + 1, paths.length);
        const entry = resolvePlaylistItemEntry(wallpaperPath, removedKeys);
        if (entry) { entries.push(entry); }
    }
    if (!paths.length) { onProgress?.(0, 0); }
    return dedupeWallpaperEntries(entries);
}

/** 让出事件循环：解析期间必须能发出进度消息、让面板重绘。 */
function yieldToEventLoop(): Promise<void> {
    return new Promise<void>(resolve => {
        const immediate = (globalThis as { setImmediate?: (cb: () => void) => unknown }).setImmediate;
        if (typeof immediate === 'function') {
            immediate(resolve);
        } else {
            setTimeout(resolve, 0);
        }
    });
}

/**
 * 分批读取播放列表，避免大量 project.json 同步解析长时间占用扩展宿主事件循环。
 * 进度回调只报告当前项，不负责发送完整面板状态。
 *
 * 每处理一项都让出一次事件循环：只有真正回到事件循环，进度消息才会被发出去，
 * 面板才能实时看到「正在加载壁纸：已加载/总数量」在走，而不是结束时一次性出现。
 */
export async function readWallpaperPlaylistAsync(
    configPath: string,
    removed: string[] = [],
    user?: string,
    onProgress?: (loaded: number, total: number) => void,
    force = false,
    playlistName?: string
): Promise<WallpaperEntry[]> {
    const snapshotKey = playlistSnapshotKey(configPath, user, removed, playlistName);
    if (!force) {
        const cached = readPlaylistSnapshot(snapshotKey); // 读取与配置/用户/列表名匹配的磁盘快照
        if (cached) {
            const filtered = applyRemovedWallpapers(cached, removed); // 按当前移除列表在内存中刷新 active 状态
            onProgress?.(filtered.length, filtered.length); // 缓存命中直接回报完成进度
            return filtered; // 返回过滤后的播放列表
        }
    }
    const started = playlistSnapshotGeneration();
    const removedKeys = new Set(removed.map(normalize));
    const paths = resolvePlaylistPaths(configPath, user, playlistName);
    const dependencies = playlistDependencies(paths);
    const entries: WallpaperEntry[] = [];
    onProgress?.(0, paths.length);

    for (const [index, wallpaperPath] of paths.entries()) {
        const entry = resolvePlaylistItemEntry(wallpaperPath, removedKeys);
        if (entry) { entries.push(entry); }
        onProgress?.(index + 1, paths.length);
        await yieldToEventLoop();
    }

    const result = dedupeWallpaperEntries(entries);
    if (snapshotKey === playlistSnapshotKey(configPath, user, removed, playlistName)) {
        writePlaylistSnapshot(snapshotKey, result, dependencies, started);
    }
    return result;
}

export function readRemovedWallpapers(globalState: { get<T>(key: string, defaultValue: T): T }): string[] {
    return globalState.get<string[]>(REMOVED_KEY, []);
}

interface WallpaperPlaylistCache {
    key: string;
    entries: WallpaperEntry[];
}

let playlistCache: WallpaperPlaylistCache | undefined;

/**
 * 记住最近一次完整解析的结果。
 *
 * 随机/上一张/自动轮播只需要候选路径，没必要为了取路径同步解析上百个
 * project.json；条件（config 路径 / 用户 / 移除列表）一致时直接复用。
 */
/**
 * 生成内存播放列表缓存键（包含移除名单，保证调用方在移除变化时不会误用旧的 active 状态）。
 *
 * @param configPath config.json 路径
 * @param user 当前用户名
 * @param removed 移除名单
 * @param playlistName 已保存播放列表名称
 * @returns 内存缓存键字符串
 */
function memoryPlaylistCacheKey(
    configPath: string,
    user: string | undefined,
    removed: string[],
    playlistName?: string
): string {
    return JSON.stringify([playlistSnapshotKey(configPath, user, removed, playlistName), [...removed].sort()]); // 组合磁盘快照键与排序后的移除名单
}

export function rememberWallpaperPlaylist(
    configPath: string,
    removed: string[],
    user: string | undefined,
    entries: WallpaperEntry[],
    playlistName?: string
): void {
    playlistCache = {
        key: memoryPlaylistCacheKey(configPath, user, removed, playlistName), // 记录包含移除名单的内存缓存键
        entries // 保存条目引用
    };
}

export function forgetWallpaperPlaylist(): void {
    playlistCache = undefined;
}

export function readCachedWallpaperPlaylist(
    configPath: string,
    removed: string[] = [],
    user?: string,
    playlistName?: string
): WallpaperEntry[] | undefined {
    return playlistCache?.key === memoryPlaylistCacheKey(configPath, user, removed, playlistName)
        ? playlistCache.entries : undefined; // 仅在配置、用户、列表名与移除名单均一致时命中
}

export function removeWallpaper(
    globalState: { get<T>(key: string, defaultValue: T): T; update(key: string, value: unknown): Thenable<void> },
    wallpaperPath: string
): Thenable<void> {
    const key = normalize(wallpaperPath);
    return mutateState(globalState, REMOVED_KEY, [] as string[], current =>
        [...current.filter(item => normalize(item) !== key), wallpaperPath]);
}

export function getWallpaperPropertyOverrides(
    globalState: { get<T>(key: string, defaultValue: T): T },
    wallpaperPath: string
): Record<string, unknown> {
    const shared = globalState as typeof globalState & { getRecordEntry?: (key: string, entry: string) => Record<string, unknown> | undefined };
    if (shared.getRecordEntry) { return shared.getRecordEntry(PROPERTIES_KEY, normalize(wallpaperPath)) || {}; }
    const all = globalState.get<Record<string, Record<string, unknown>>>(PROPERTIES_KEY, {});
    return all[normalize(wallpaperPath)] || {};
}

export async function setWallpaperProperty(
    globalState: { get<T>(key: string, defaultValue: T): T; update(key: string, value: unknown): Thenable<void> },
    wallpaperPath: string,
    key: string,
    value: unknown
): Promise<void> {
    await setWallpaperProperties(globalState, wallpaperPath, { [key]: value });
}

export async function setWallpaperProperties(
    globalState: { get<T>(key: string, defaultValue: T): T; update(key: string, value: unknown): Thenable<void> },
    wallpaperPath: string,
    properties: Record<string, unknown>
): Promise<void> {
    await mutateState(globalState, PROPERTIES_KEY, {} as Record<string, Record<string, unknown>>, all => ({
        ...all,
        [normalize(wallpaperPath)]: { ...(all[normalize(wallpaperPath)] || {}), ...properties }
    }));
}
