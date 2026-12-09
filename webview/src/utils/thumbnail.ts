export const THUMB_WIDTH = 640;
export const THUMB_HEIGHT = 360;

export function fitThumbSize(
    width: number,
    height: number,
    maxWidth = THUMB_WIDTH,
    maxHeight = THUMB_HEIGHT
): { width: number; height: number } {
    if (!width || !height) { return { width: maxWidth, height: maxHeight }; }
    const scale = Math.min(maxWidth / width, maxHeight / height, 1);
    return {
        width: Math.max(1, Math.round(width * scale)),
        height: Math.max(1, Math.round(height * scale))
    };
}

export function renderThumbnailDataUrl(
    source: CanvasImageSource,
    sourceWidth: number,
    sourceHeight: number,
    options: { maxWidth?: number; maxHeight?: number; quality?: number } = {}
): string {
    const size = fitThumbSize(
        sourceWidth,
        sourceHeight,
        options.maxWidth ?? THUMB_WIDTH,
        options.maxHeight ?? THUMB_HEIGHT
    );
    const canvas = document.createElement('canvas');
    canvas.width = size.width;
    canvas.height = size.height;
    const context = canvas.getContext('2d');
    if (!context) { return ''; }
    context.drawImage(source, 0, 0, canvas.width, canvas.height);
    return canvas.toDataURL('image/jpeg', options.quality ?? 0.75);
}
