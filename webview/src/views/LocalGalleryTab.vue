<template>
    <div class="local-gallery">
        <!-- Source actions are kept on the playlist page, not the home page. -->
        <div class="actions-bar" :class="{ 'is-pair': state.sourceMode === 'wallpaper' }">
            <el-button v-if="state.sourceMode === 'file'" type="primary" size="small" :title="t('selectImage')" @click="onPick">
                <el-icon><Plus /></el-icon>
                <span>{{ t('selectImage') }}</span>
            </el-button>
            <el-button v-if="state.sourceMode === 'folder'" size="small" :title="t('addDirectory')" @click="onAddDir">
                <el-icon><FolderAdd /></el-icon>
                <span>{{ t('addDirectory') }}</span>
            </el-button>
            <!-- Wallpaper 模式：选择配置文件 + 重新读取，各占一半 -->
            <template v-if="state.sourceMode === 'wallpaper'">
                <el-button size="small" :title="t('selectWallpaperConfig')" @click="onSelectWallpaperConfig">
                    <el-icon><FolderOpened /></el-icon>
                    <span>{{ t('selectWallpaperConfig') }}</span>
                </el-button>
                <el-button size="small" :loading="reloadingConfig" :title="t('reloadWallpaperConfigHint')" @click="onReloadWallpaperConfig">
                    <el-icon v-if="!reloadingConfig"><Refresh /></el-icon>
                    <span>{{ t('reloadWallpaperConfig') }}</span>
                </el-button>
            </template>
        </div>

        <el-card class="grid-card wallpaper-playlist-card" shadow="never">
            <template #header>
                <div class="folder-header">
                    <span class="card-title"><el-icon><VideoCamera /></el-icon>{{ t('wallpaperList') }}</span>
                    <el-button class="back-to-top" circle size="small" :title="t('backToTop')" @click="scrollToTop">
                        <el-icon><Top /></el-icon>
                    </el-button>
                </div>
            </template>
            <el-select
                v-if="state.sourceMode === 'wallpaper'"
                class="saved-playlist-select"
                size="small"
                :model-value="state.wallpaperPlaylistName"
                :aria-label="t('selectSavedWallpaperPlaylist')"
                :placeholder="t('selectSavedWallpaperPlaylist')"
                :disabled="state.wallpaperPlaylistNames.length === 0"
                @change="onSelectSavedWallpaperPlaylist"
            >
                <el-option v-for="name in state.wallpaperPlaylistNames" :key="name" :label="name" :value="name" />
            </el-select>
            <div class="playlist-tools">
                <el-input v-model="wallpaperSearch" size="small" clearable :placeholder="t('searchWallpapers')" />
                <el-button size="small" type="primary" :title="t('randomWallpaper')" @click="onRandomWallpaper"><el-icon><RefreshRight /></el-icon></el-button>
            </div>
            <div v-if="showPlaylistProgress" class="playlist-progress" role="status">{{ displayLoadingDescription }}</div>
            <div v-if="displayWallpapers.length === 0" class="playlist-empty">
                <!-- 触发加载后就在空态原来的位置显示实时进度，而不是「没有壁纸」。 -->
                <div v-if="isLoadingPlaylist" class="playlist-loading" role="status" :aria-label="displayLoadingDescription">
                    <el-icon class="is-loading playlist-loading-icon"><Loading /></el-icon>
                </div>
                <el-empty v-else :description="emptyDescription" :image-size="50" />
            </div>
            <div ref="listElement" class="wallpaper-list" @scroll="onListScroll">
                <div :style="{ height: Math.max(0, displayWallpapers.length * ROW_HEIGHT - 6) + 'px', position: 'relative', flexShrink: 0 }">
                <div v-for="(wallpaper, index) in visibleWallpapers" :key="wallpaper.path" class="wallpaper-row" :style="{ position: 'absolute', top: (windowStart + index) * ROW_HEIGHT + 'px', left: 0, right: 0 }" :class="{ 'is-current': wallpaper.path === config.imagePath }" :data-pkg="sceneKey(wallpaper)" :data-cover="projectCoverSource(wallpaper)" :ref="registerThumb" @click="onSelectWallpaper(wallpaper)" @mouseenter="onPkgHover(sceneKey(wallpaper))" @contextmenu.prevent="onRowContextMenu($event, wallpaper.path)">
                    <template v-if="projectCoverSource(wallpaper)">
                        <img v-if="getProjectCover(projectCoverSource(wallpaper))" :src="getProjectCover(projectCoverSource(wallpaper))" :alt="wallpaper.title" class="wallpaper-preview" />
                        <div v-else class="wallpaper-preview wallpaper-preview-empty"><el-icon><Picture /></el-icon></div>
                    </template>
                    <video
                        v-else-if="(wallpaper.mediaSource || wallpaper.preview) && isVideoPath(wallpaper.path) && !mediaFrames[imageKey(wallpaper)] && isThumbnailReady(mediaCacheKey(wallpaper))"
                        :key="imageKey(wallpaper)"
                        :src="wallpaper.mediaSource || wallpaper.preview"
                        :data-video="imageKey(wallpaper)"
                        :ref="registerVideoThumb"
                        muted
                        playsinline
                        preload="none"
                        class="wallpaper-preview"
                        @loadedmetadata="captureVideoFrame($event, imageKey(wallpaper))"
                        @loadeddata="captureVideoFrame($event, imageKey(wallpaper))"
                        @canplay="captureVideoFrame($event, imageKey(wallpaper))"
                    />
                    <img v-else-if="isVideoPath(wallpaper.path) && mediaFrames[imageKey(wallpaper)]" :src="mediaFrames[imageKey(wallpaper)]" :alt="wallpaper.title" class="wallpaper-preview" />
                    <img v-else-if="isWallpaperPkgPath(wallpaper.path) && pkgFrames[sceneKey(wallpaper)]" :src="pkgFrames[sceneKey(wallpaper)]" :alt="t('scenePreviewAlt')" class="wallpaper-preview" />
                    <div v-else-if="isWallpaperPkgPath(wallpaper.path)" class="wallpaper-preview wallpaper-preview-empty" :title="pkgErrors[sceneKey(wallpaper)] || t('scenePreviewRendering')">
                        <el-icon v-if="pkgLoading[sceneKey(wallpaper)]" class="is-loading"><Loading /></el-icon>
                        <el-icon v-else-if="pkgErrors[sceneKey(wallpaper)]"><WarningFilled /></el-icon>
                        <el-icon v-else><Picture /></el-icon>
                    </div>
                    <img v-else-if="mediaFrames[imageKey(wallpaper)]" :src="mediaFrames[imageKey(wallpaper)]" :alt="wallpaper.title" class="wallpaper-preview" />
                    <img v-else-if="(wallpaper.mediaSource || wallpaper.preview) && !isVideoPath(wallpaper.path) && isThumbnailReady(mediaCacheKey(wallpaper))" :src="wallpaper.mediaSource || wallpaper.preview" :alt="wallpaper.title" loading="lazy" class="wallpaper-preview" @load="captureImageThumb($event, imageKey(wallpaper))" />
                    <div v-else class="wallpaper-preview wallpaper-preview-empty"><el-icon><Picture /></el-icon></div>
                    <div class="wallpaper-info">
                        <strong :title="wallpaper.title">{{ wallpaper.title }}</strong>
                    </div>
                    <div class="wallpaper-actions">
                    <el-button size="small" text :type="isPinned(wallpaper.path) ? 'primary' : 'default'"
                        :title="t(isPinned(wallpaper.path) ? 'unpinWallpaper' : 'pinWallpaper')"
                        :aria-label="t(isPinned(wallpaper.path) ? 'unpinWallpaper' : 'pinWallpaper')"
                        :aria-pressed="isPinned(wallpaper.path)" @click.stop="onPinWallpaper(wallpaper.path)">
                        <el-icon><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M8 3h8M9 3v6l-3 3v2h12v-2l-3-3V3M12 14v7" /></svg></el-icon>
                    </el-button>
                    <el-button size="small" text type="danger" :title="t('removeFromPlaylist')" @click.stop="onRemoveWallpaper(wallpaper.path)"><el-icon><Delete /></el-icon></el-button>
                    </div>
                </div>
                </div>
            </div>
        </el-card>

        <!-- 右键菜单：在文件资源管理器中定位当前壁纸 -->
        <div
            v-if="contextMenu.visible"
            class="context-menu"
            :style="{ left: contextMenu.x + 'px', top: contextMenu.y + 'px' }"
            @click.stop
            @contextmenu.prevent
        >
            <button type="button" class="context-menu-item" @click="onRevealInExplorer">
                <el-icon><FolderOpened /></el-icon>
                <span>{{ t('revealInExplorer') }}</span>
            </button>
        </div>

    </div>
</template>

<script setup lang="ts">
import { computed, nextTick, onMounted, onUnmounted, onUpdated, reactive, ref, watch } from 'vue';
import { Plus, FolderAdd, FolderOpened, Picture, VideoCamera, Delete, Loading, WarningFilled, RefreshRight, Refresh, Top } from '@element-plus/icons-vue';
import { useI18n } from '../composables/useI18n';
import { useBridge } from '../composables/useBridge';
import { useScenePreview } from '../composables/useScenePreview';
import { config, state } from '../composables/useStore';
import { ActionType } from '../constants';
import { isVideoPath, isWallpaperPkgPath } from '../utils/media';
import { getThumbnail, setThumbnail, thumbnailView, ensureThumbnails, isThumbnailReady } from '../composables/useThumbnailCache';
import { getProjectCover, requestProjectCover } from '../composables/useProjectCover';
import { mediaPathKey } from '../../../src/mediaTypes';

const { t } = useI18n();
const bridge = useBridge();
const scenePreview = useScenePreview();
const wallpaperSearch = ref('');
const listElement = ref<HTMLElement>();
const ROW_HEIGHT = 60;
const scrollTop = ref(0);
const viewportHeight = ref(480);
let resizeObserver: ResizeObserver | undefined;

/** 三种来源归一成同一种行结构：标题取项目名（Wallpaper 配置）或文件名（其余两种）。 */
interface GalleryItem {
    path: string;
    title: string;
    description: string;
    preview: string;
    mediaSource: string;
    sceneSource: string;
    active: boolean;
}

/**
 * 播放列表空了要区分两种情况：
 * - 配置里真没有壁纸（找不到当前用户 / 该用户列表为空）→ 用扩展推来的具体原因；
 * - 有壁纸但都被「从播放列表移除」→ 沿用通用文案。
 */
const emptyDescription = computed(() => {
    if (state.sourceMode === 'wallpaper'
        && state.wallpaperPlaylist.length === 0
        && state.wallpaperNotice) {
        return state.wallpaperNotice;
    }
    return t('wallpaperPlaylistEmpty');
});

const isLoadingPlaylist = computed(() =>
    state.sourceMode === 'wallpaper' && (state.wallpaperLoading || !state.wallpaperLoadedOnce)
);

const showPlaylistProgress = computed(() =>
    state.sourceMode === 'wallpaper' && (isLoadingPlaylist.value || (state.wallpaperLoadedOnce && !state.wallpaperNotice))
);

const displayLoadingDescription = computed(() => {
    if (!showPlaylistProgress.value) { return ''; }
    // 总数还没盘出来时显示 0/?，避免出现「0/0」这种像加载完了的文案。
    const total = isLoadingPlaylist.value && state.wallpaperTotal === 0 ? '?' : String(state.wallpaperTotal);
    return t('wallpaperPlaylistLoading')
        .replace('{loaded}', String(state.wallpaperLoaded))
        .replace('{total}', total);
});

const displayWallpapers = computed<GalleryItem[]>(() => {
    // 触发加载后清空旧列表：这一块只显示加载进度，加载完再由扩展推送新列表。
    if (isLoadingPlaylist.value) { return []; }
    const source: GalleryItem[] = state.sourceMode === 'wallpaper'
        ? state.wallpaperPlaylist
            .filter(item => item.active)
            .map(item => ({
                path: item.path,
                title: item.title,
                description: item.description,
                preview: item.preview,
                mediaSource: item.mediaSource || '',
                sceneSource: item.sceneSource || '',
                active: true
            }))
        : (state.sourceMode === 'folder' ? state.folderImages : state.localFiles)
            .map(item => ({
                path: item.path,
                title: item.name,
                description: '',
                preview: item.display,
                mediaSource: item.display,
                sceneSource: isWallpaperPkgPath(item.path) ? item.display : '',
                active: true
            }));
    const query = wallpaperSearch.value.trim().toLowerCase();
    const filtered = query
        ? source.filter(item => `${item.title}\n${item.description}\n${item.path}`.toLowerCase().includes(query))
        : source.slice();
    // 当前壁纸永远排在第一行。
    filtered.sort((a, b) => Number(b.path === config.imagePath) - Number(a.path === config.imagePath));
    return filtered;
});

function sceneKey(wallpaper: { path: string; sceneSource?: string }): string {
    return isWallpaperPkgPath(wallpaper.path) ? (wallpaper.sceneSource || '') : '';
}

const windowStart = computed(() => Math.max(0, Math.floor(scrollTop.value / ROW_HEIGHT) - 4));
const visibleWallpapers = computed(() => displayWallpapers.value.slice(windowStart.value,
    windowStart.value + Math.ceil(viewportHeight.value / ROW_HEIGHT) + 8));
function onListScroll(event: Event) {
    scrollTop.value = (event.currentTarget as HTMLElement).scrollTop;
    closeContextMenu();
}
watch(displayWallpapers, () => {
    const maximum = Math.max(0, displayWallpapers.value.length * ROW_HEIGHT - viewportHeight.value);
    if (scrollTop.value > maximum) {
        scrollTop.value = maximum;
        if (listElement.value) { listElement.value.scrollTop = maximum; }
    }
});

/** pkg 的 webview URI → 共用有界缩略图缓存中的首帧，不另存图片副本。 */
const pkgFrames = thumbnailView(key => `scene:${key}`);
/** pkg 的 webview URI → 正在渲染 */
const pkgLoading = reactive<Record<string, boolean>>({});
/** pkg 的 webview URI → 失败原因 */
const pkgErrors = reactive<Record<string, string>>({});
const mediaFrames = thumbnailView(key => `${isVideoPath(key) ? 'video' : 'image'}:${key}`);

/** Covers only affect Wallpaper list rows; original media/home caches remain intact. */
const failedProjectCovers = reactive<Record<string, boolean>>({});
const projectCoverJobs = new Map<string, AbortController>();
function projectCoverSource(item: { preview?: string }): string {
    const source = state.sourceMode === 'wallpaper' ? item.preview || '' : '';
    return source && !failedProjectCovers[source] ? source : '';
}
function loadProjectCover(source: string): void {
    if (!source || getProjectCover(source) || projectCoverJobs.has(source)) { return; }
    const controller = new AbortController();
    projectCoverJobs.set(source, controller);
    void requestProjectCover(source, controller.signal).then(value => {
        if (controller.signal.aborted) { return; }
        if (!value) {
            failedProjectCovers[source] = true;
            const keys = Object.keys(failedProjectCovers);
            if (keys.length > 600) { delete failedProjectCovers[keys[0]]; }
            hydrateVideoThumbnails();
            void nextTick(scanThumbs);
        }
    }).finally(() => {
        if (projectCoverJobs.get(source) === controller) { projectCoverJobs.delete(source); }
    });
}


/**
 * 抓取视频首帧做缩略图。
 *
 * 必须缩放到缩略图的显示尺寸再编码：列表里只显示 72×40 px，而 4K 视频原始帧
 * 是 3840×2160 —— 一张 JPEG 能到 1 MB，几十张就把缓存和传输通道全堵死
 * （持久缓存有容量上限，超出的条目根本推不到面板，表现就是"有缓存还是要重新加载"）。
 */
const THUMB_WIDTH = 640;
const THUMB_HEIGHT = 360;

function fitThumbSize(width: number, height: number): { width: number; height: number } {
    if (!width || !height) { return { width: THUMB_WIDTH, height: THUMB_HEIGHT }; }
    const scale = Math.min(THUMB_WIDTH / width, THUMB_HEIGHT / height, 1);
    return {
        width: Math.max(1, Math.round(width * scale)),
        height: Math.max(1, Math.round(height * scale))
    };
}

/** 使用包含文件签名的媒体 URI，与首页共享缓存键。 */
function imageKey(wallpaper: { path: string; mediaSource?: string; preview?: string }): string {
    return wallpaper.mediaSource || wallpaper.preview || wallpaper.path;
}
function mediaCacheKey(wallpaper: GalleryItem): string {
    return `${isVideoPath(wallpaper.path) ? 'video' : 'image'}:${imageKey(wallpaper)}`;
}

/**
 * 图片缩略图：首帧由浏览器直接绘制，同时按缩略尺寸存一份到缓存。
 * 下次（滚动回来 / 重开面板）直接用缓存的小图，不再解码原图。
 */
function captureImageThumb(event: Event, key: string) {
    if (!key || mediaFrames[key]) { return; }
    const img = event.currentTarget as HTMLImageElement | null;
    if (!img || !img.naturalWidth || !img.naturalHeight) { return; }
    const size = fitThumbSize(img.naturalWidth, img.naturalHeight);
    const canvas = document.createElement('canvas');
    canvas.width = size.width;
    canvas.height = size.height;
    const context = canvas.getContext('2d');
    if (!context) { return; }
    try {
        context.drawImage(img, 0, 0, canvas.width, canvas.height);
        const dataUrl = canvas.toDataURL('image/jpeg', 0.75);
        mediaFrames[key] = dataUrl;
        setThumbnail(`image:${key}`, dataUrl);
    } catch (error) {
        // 跨域/超大图可能失败，忽略即可（原图仍会正常显示）。
        console.warn('[WallpaperStudio] Failed to capture image preview:', key, error);
    }
}

function captureVideoFrame(event: Event, key: string) {
    if (mediaFrames[key]) { return; }
    const video = event.currentTarget as HTMLVideoElement | null;
    if (!video || !video.videoWidth || !video.videoHeight) { return; }
    if (video.readyState < HTMLMediaElement.HAVE_CURRENT_DATA) {
        // preload=auto 会继续解码；等待 loadeddata/canplay 再捕获。
        // DOM 事件的 currentTarget 在异步回调中已被清空，不能靠 play().then 重用事件。
        return;
    }
    const size = fitThumbSize(video.videoWidth, video.videoHeight);
    const canvas = document.createElement('canvas');
    canvas.width = size.width;
    canvas.height = size.height;
    const context = canvas.getContext('2d');
    if (!context) { return; }
    try {
        context.drawImage(video, 0, 0, canvas.width, canvas.height);
        mediaFrames[key] = canvas.toDataURL('image/jpeg', 0.75);
        setThumbnail(`video:${key}`, mediaFrames[key]);
    } catch (error) {
        console.warn('[WallpaperStudio] Failed to capture video preview:', key, error);
        return;
    }
    video.pause();
}

/** 首帧缓存优先：命中就直接用，不再加载视频文件。 */
function hydrateVideoThumbnails() {
    void ensureThumbnails(visibleWallpapers.value.filter(item => !projectCoverSource(item)).map(item => isWallpaperPkgPath(item.path) ? `scene:${sceneKey(item)}` : mediaCacheKey(item)));
    visibleWallpapers.value.forEach(item => {
        const key = imageKey(item);
        if (mediaFrames[key]) { return; }
        if (isVideoPath(item.path)) {
            const cached = getThumbnail(`video:${key}`);
            if (cached) { mediaFrames[key] = cached; }
            return;
        }
        if (!isWallpaperPkgPath(item.path)) {
            const cached = getThumbnail(`image:${key}`);
            if (cached) { mediaFrames[key] = cached; }
        }
    });
}

function onPick()      { bridge.post({ type: 'runAction', action: ActionType.SelectPictures }); }
function onAddDir()    { bridge.post({ type: 'runAction', action: ActionType.AddDirectory }); }
function onSelectWallpaperConfig() { bridge.post({ type: 'selectWallpaperConfig' }); }

/** 重新读取当前 config.json（不重新选文件）。 */
const reloadingConfig = ref(false);
let reloadTimer: ReturnType<typeof setTimeout> | undefined;
function onSelectSavedWallpaperPlaylist(name: string) {
    bridge.post({ type: 'selectWallpaperPlaylist', name });
}

function onReloadWallpaperConfig() {
    if (reloadingConfig.value) { return; }
    reloadingConfig.value = true;
    for (const source of Object.keys(failedProjectCovers)) { delete failedProjectCovers[source]; }
    bridge.post({ type: 'reloadWallpaperConfig' });
    // 扩展侧读盘 + 重建列表通常几十毫秒，这里给按钮一个最短展示时间，
    // 避免闪烁；同时兜底复位，防止消息丢失后按钮永久转圈。
    if (reloadTimer) { clearTimeout(reloadTimer); }
    reloadTimer = setTimeout(() => { reloadingConfig.value = false; reloadTimer = undefined; }, 1200);
}
onUnmounted(() => { if (reloadTimer) { clearTimeout(reloadTimer); } });
function onRandomWallpaper() { bridge.post({ type: 'randomWallpaper' }); }
function onSelectWallpaper(wallpaper: { path: string }) {
    bridge.post({ type: 'useWallpaper', path: wallpaper.path });
}
function isPinned(path: string): boolean {
    return !!config.pinnedImagePath && mediaPathKey(path) === mediaPathKey(config.pinnedImagePath);
}
function onPinWallpaper(path: string) {
    bridge.post({ type: 'setWallpaperPinned', path, pinned: !isPinned(path) });
}
function onRemoveWallpaper(path: string) { bridge.post({ type: 'removePlaylistItem', path, mode: state.sourceMode }); }

/** 列表右键菜单：目前只有「在文件资源管理器中显示」。 */
const contextMenu = reactive({ visible: false, x: 0, y: 0, path: '' });

function onRowContextMenu(event: MouseEvent, path: string) {
    if (!path) { return; }
    const MENU_WIDTH = 190;
    const MENU_HEIGHT = 40;
    contextMenu.x = Math.min(event.clientX, Math.max(0, window.innerWidth - MENU_WIDTH - 8));
    contextMenu.y = Math.min(event.clientY, Math.max(0, window.innerHeight - MENU_HEIGHT - 8));
    contextMenu.path = path;
    contextMenu.visible = true;
}

function closeContextMenu() {
    contextMenu.visible = false;
    contextMenu.path = '';
}

function onRevealInExplorer() {
    const path = contextMenu.path;
    closeContextMenu();
    if (!path) { return; }
    bridge.post({ type: 'revealInExplorer', path });
}

function onGlobalPointerDown(event: Event) {
    if (!contextMenu.visible) { return; }
    const target = event.target as HTMLElement | null;
    if (target?.closest('.context-menu')) { return; }
    closeContextMenu();
}

function onGlobalKeydown(event: KeyboardEvent) {
    if (contextMenu.visible && event.key === 'Escape') { closeContextMenu(); }
}

function scrollToTop() {
    listElement.value?.scrollTo({ top: 0, behavior: 'smooth' });
}

let videoObserver: IntersectionObserver | null = null;
let observedVideos = new WeakSet<Element>();
/** 视频缩略图：默认 preload=none，只有进入视口（或就是当前壁纸）才开始加载。 */
function registerVideoThumb(el: any) {
    const node = el as HTMLVideoElement | null;
    // ref 可能在布局前或 Tab 隐藏时触发。先观察，IntersectionObserver 会在可见时加载。
    if (!node || !node.dataset.video || node.dataset.thumbRequested || observedVideos.has(node)) { return; }
    observedVideos.add(node);
    if (node.closest('.is-current')) {
        node.dataset.thumbRequested = 'true';
        node.preload = 'auto';
        node.load();
        return;
    }
    if (!videoObserver) {
        videoObserver = new IntersectionObserver(entries => {
            entries.forEach(entry => {
                if (!entry.isIntersecting) { return; }
                const video = entry.target as HTMLVideoElement;
                videoObserver?.unobserve(video);
                video.dataset.thumbRequested = 'true';
                video.preload = 'auto';
                video.load();
            });
        }, { rootMargin: '120px' });
    }
    videoObserver.observe(node);
}

function onPkgHover(display: string | undefined, priority = false) {
    const item = visibleWallpapers.value.find(item => sceneKey(item) === display);
    if (item && projectCoverSource(item)) { return; }
    if (!display || pkgFrames[display] || pkgErrors[display]) { return; }
    const cached = scenePreview.previewOf(display);
    if (cached) { pkgFrames[display] = cached; return; }
    if (pkgLoading[display]) { return; }
    pkgLoading[display] = true;
    void scenePreview.requestPreview(display, priority).then(url => {
        pkgLoading[display] = false;
        if (url) {
            pkgFrames[display] = url;
        } else {
            const error = scenePreview.lastError(display);
            if (error) { pkgErrors[display] = error; }
        }
    });
}

let observer: IntersectionObserver | null = null;
let coverObserver: IntersectionObserver | null = null;
let observed = new WeakSet<Element>();

function ensureObserver(coverOnly = false): IntersectionObserver {
    const existing = coverOnly ? coverObserver : observer;
    if (existing) { return existing; }
    const created = new IntersectionObserver(entries => {
        entries.forEach(entry => {
            if (!entry.isIntersecting) { return; }
            const node = entry.target as HTMLElement;
            const cover = node.dataset.cover || '';
            const display = node.dataset.pkg || '';
            created.unobserve(entry.target);
            observed.delete(entry.target);
            if (cover) { loadProjectCover(cover); }
            else { onPkgHover(display); }
        });
    }, { rootMargin: coverOnly ? '0px' : '120px' });
    if (coverOnly) { coverObserver = created; }
    else { observer = created; }
    return created;
}

/** 封面进入可视区后加载；无可用封面时保留原场景预加载流程。 */
function registerThumb(el: any) {
    const node = el as HTMLElement | null;
    if (!node || !node.dataset) { return; }
    if (node.dataset.cover) {
        if (!getProjectCover(node.dataset.cover) && !observed.has(node)) {
            observed.add(node);
            ensureObserver(true).observe(node);
        }
        return;
    }
    if (!node.getClientRects().length || !node.dataset.pkg) { return; }
    if (pkgFrames[node.dataset.pkg] || pkgErrors[node.dataset.pkg]) { return; }
    if (node.closest('.is-current')) {
        onPkgHover(node.dataset.pkg, true);
        return;
    }
    if (observed.has(node)) { return; }
    observed.add(node);
    ensureObserver().observe(node);
}

/** 列表/搜索变化后把新出现的缩略图纳入观察（重复 observe 是幂等的）。 */
function scanThumbs() {
    document.querySelectorAll<HTMLElement>('.wallpaper-list [data-pkg]').forEach(node => {
        if (node.dataset.cover) { registerThumb(node); return; }
        const display = node.dataset.pkg || '';
        if (!display) { return; }
        const cached = scenePreview.previewOf(display);
        if (cached) {
            if (!pkgFrames[display]) { pkgFrames[display] = cached; }
            return;
        }
        registerThumb(node);
    });
}

watch(visibleWallpapers, () => {
    const covers = new Set(visibleWallpapers.value.map(projectCoverSource).filter(Boolean));
    for (const [source, controller] of projectCoverJobs) {
        if (!covers.has(source)) { controller.abort(); projectCoverJobs.delete(source); }
    }
    // el-card 的 slot 可以单独更新而不触发本组件 onUpdated。
    // 列表异步到达后必须主动查缓存，否则视频一直停留在 isThumbnailReady=false。
    hydrateVideoThumbnails();
    scenePreview.cancelQueuedExcept(new Set(visibleWallpapers.value.filter(item => !projectCoverSource(item)).map(sceneKey).filter(Boolean)));
    observer?.disconnect();
    coverObserver?.disconnect();
    videoObserver?.disconnect();
    observed = new WeakSet();
    observedVideos = new WeakSet();
    void nextTick(() => {
        scanThumbs();
        listElement.value?.querySelectorAll<HTMLVideoElement>('video[data-video]').forEach(registerVideoThumb);
    });
});

function onGalleryVisibility() {
    if (!document.hidden) {
        scanThumbs();
        listElement.value?.querySelectorAll<HTMLVideoElement>('video[data-video]').forEach(registerVideoThumb);
    }
}

onMounted(() => {
    document.addEventListener('visibilitychange', onGalleryVisibility);
    if (listElement.value && typeof ResizeObserver !== 'undefined') {
        resizeObserver = new ResizeObserver(() => { viewportHeight.value = listElement.value?.clientHeight || 480; });
        resizeObserver.observe(listElement.value);
        viewportHeight.value = listElement.value.clientHeight || 480;
    }
    void nextTick(() => {
        hydrateVideoThumbnails();
        scanThumbs();
    });
    window.addEventListener('pointerdown', onGlobalPointerDown, true);
    window.addEventListener('keydown', onGlobalKeydown, true);
    window.addEventListener('blur', closeContextMenu);
    listElement.value?.addEventListener('scroll', closeContextMenu, { passive: true });
});

onUpdated(() => {
    hydrateVideoThumbnails();
    scanThumbs();
});

onUnmounted(() => {
    projectCoverJobs.forEach(controller => controller.abort());
    projectCoverJobs.clear();
    document.removeEventListener('visibilitychange', onGalleryVisibility);
    resizeObserver?.disconnect();
    scenePreview.cancelQueuedExcept(new Set());
    observer?.disconnect();
    observer = null;
    coverObserver?.disconnect();
    coverObserver = null;
    videoObserver?.disconnect();
    videoObserver = null;
    window.removeEventListener('pointerdown', onGlobalPointerDown, true);
    window.removeEventListener('keydown', onGlobalKeydown, true);
    window.removeEventListener('blur', closeContextMenu);
    listElement.value?.removeEventListener('scroll', closeContextMenu);
});
</script>

<style lang="scss" scoped>
.local-gallery { display: flex; flex-direction: column; gap: 12px; }
/* 三个来源按钮各占一整行 */
.actions-bar {
    display: flex;
    flex-direction: column;
    gap: 8px;
    .el-button {
        flex: 1 1 100%;
        width: 100%;
        margin-left: 0;
        justify-content: center;
    }
    /* Wallpaper 模式：选择配置 + 重新读取 并排各占一半 */
    .el-button + .el-button {
        margin-left: 0;
    }
    &.is-pair {
        flex-direction: row;
        .el-button {
            flex: 1 1 0;
            width: auto;
            min-width: 0;
        }
    }
}
.saved-playlist-select { width: 100%; margin-bottom: 8px; }
.playlist-tools { display: flex; gap: 8px; margin-bottom: 8px; }
.playlist-tools .el-input { flex: 1; }
.wallpaper-list {
    display: flex;
    flex-direction: column;
    gap: 6px;
    max-height: calc(100vh - 220px);
    min-height: 200px;
    overflow-y: auto;
    padding-right: 2px;
}
.back-to-top { flex: 0 0 auto; }

.context-menu {
    position: fixed;
    z-index: 3000;
    min-width: 180px;
    padding: 4px;
    border-radius: 6px;
    background: var(--vscode-menu-background, var(--studio-input-bg));
    border: 1px solid var(--vscode-menu-border, var(--vscode-editorWidget-border));
    box-shadow: 0 8px 24px rgba(0, 0, 0, 0.45);
}
.context-menu-item {
    display: flex;
    align-items: center;
    gap: 8px;
    width: 100%;
    padding: 6px 10px;
    border: 0;
    border-radius: 4px;
    background: transparent;
    color: var(--vscode-menu-foreground, var(--vscode-foreground));
    font: inherit;
    font-size: 12px;
    text-align: left;
    cursor: pointer;
    &:hover { background: var(--vscode-menu-selectionBackground, rgba(56, 189, 248, 0.28)); }
}
.wallpaper-row { display: flex; align-items: center; height: 54px; box-sizing: border-box; gap: 8px; padding: 6px; border-radius: 6px; background: var(--studio-input-bg); cursor: default; border: 1px solid transparent; }
.wallpaper-row:hover { border-color: #3b82f6; box-shadow: 0 0 0 1px rgba(59, 130, 246, 0.35); }
.wallpaper-row.is-current { outline: 1px solid var(--studio-accent); }
.wallpaper-preview { width: 72px; height: 40px; object-fit: cover; border-radius: 4px; background: #000; flex: 0 0 auto; }
.wallpaper-preview-empty { display: flex; align-items: center; justify-content: center; color: var(--vscode-descriptionForeground); }
.playlist-loading-icon { font-size: 34px; color: var(--el-color-primary); }
.playlist-progress { width: 100%; min-width: 0; margin-bottom: 8px; color: var(--vscode-descriptionForeground); font-size: 12px; overflow-wrap: anywhere; }
.playlist-loading {
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 8px;
    padding: 22px 0;
    color: var(--vscode-descriptionForeground);
    font-size: 13px;
}
.wallpaper-info { min-width: 0; flex: 1; display: flex; flex-direction: column; gap: 2px; }
.wallpaper-info strong { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.wallpaper-actions { display: flex; align-items: center; gap: 2px; flex: 0 0 auto; }
.wallpaper-actions .el-button { margin-left: 0; width: 24px; height: 24px; padding: 4px; }


.folder-header {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    width: 100%;
}

</style>
