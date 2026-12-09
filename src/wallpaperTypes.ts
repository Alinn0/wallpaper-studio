export interface WallpaperProperty {
    key: string;
    type: string;
    text: string;
    value: unknown;
    min?: number;
    max?: number;
    step?: number;
    options?: Array<{ label: string; value: string }>;
}

export interface WallpaperEntry {
    path: string;
    title: string;
    description: string;
    preview: string;
    sceneSource: string;
    active: boolean;
    properties: WallpaperProperty[];
}
