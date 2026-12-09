import * as fs from 'fs';
import * as path from 'path';
import * as lockfile from 'proper-lockfile';

export interface FileLockOptions {
    retries?: number;
    stale?: number;
    fsImpl?: Pick<typeof fs, 'mkdirSync'>;
}

/** Acquire a cross-process lock on a JSON state file, ensuring its directory exists. */
export async function withJsonFileLock<T>(
    filePath: string,
    operation: () => T | Promise<T>,
    options: FileLockOptions = {}
): Promise<T> {
    const mkdirSync = options.fsImpl ? options.fsImpl.mkdirSync : fs.mkdirSync;
    mkdirSync(path.dirname(filePath), { recursive: true });
    const release = await lockfile.lock(filePath, {
        realpath: false,
        retries: { retries: options.retries ?? 12, minTimeout: 25, maxTimeout: 250 },
        stale: options.stale ?? 5000
    });
    try {
        return await operation();
    } finally {
        await release();
    }
}

export interface FileWatchOptions {
    interval?: number;
    fsImpl?: Pick<typeof fs, 'watchFile' | 'unwatchFile'>;
}

/** Watch a JSON state file using stat polling that survives atomic renames. */
export function watchJsonFile(
    filePath: string,
    onChange: () => void,
    options: FileWatchOptions = {}
): { dispose(): void } {
    const watch = options.fsImpl ? options.fsImpl.watchFile : fs.watchFile;
    const unwatch = options.fsImpl ? options.fsImpl.unwatchFile : fs.unwatchFile;
    const listener = () => onChange();
    watch(filePath, { interval: options.interval ?? 500, persistent: false }, listener);
    return { dispose: () => unwatch(filePath, listener) };
}

/** Compute a lightweight stat signature for cache invalidation. */
export function fileStatSignature(
    stat: Pick<fs.Stats, 'size' | 'mtimeMs' | 'ctimeMs'> & { ino?: number },
    includeInode = false
): string {
    return includeInode && stat.ino !== undefined
        ? `${stat.size}:${stat.mtimeMs}:${stat.ctimeMs}:${stat.ino}`
        : `${stat.size}:${stat.mtimeMs}:${stat.ctimeMs}`;
}
