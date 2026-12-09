import * as crypto from 'crypto';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import * as fse from 'fs-extra';

export enum SystemType {
    WINDOWS = 'Windows_NT',
    MACOS = 'Darwin',
    LINUX = 'Linux'
}

export type ElevatedExec = (command: string) => Promise<unknown>;
export type ElevationOs = Pick<typeof os, 'tmpdir' | 'type'>;
export type ElevationFse = Pick<typeof fse, 'writeFile' | 'remove'>;

export function quoteWinPath(filePath: string): string {
    return `"${filePath}"`;
}

/** POSIX shell 单引号转义：sudo 下路径里的 $ / 反引号 / 双引号都不会被解释。 */
export function quotePosixPath(filePath: string): string {
    return `'${filePath.replace(/'/g, `'\\''`)}'`;
}

export function quoteShellPath(filePath: string, osImpl: Pick<typeof os, 'type'> = os): string {
    return osImpl.type() === SystemType.WINDOWS ? quoteWinPath(filePath) : quotePosixPath(filePath);
}

/**
 * 先直接写；明确的权限错误才提权复制这一个文件，不修改安装目录 ACL。
 * 自动轮播不触发提权提示，错误交由调度器记录和重试。
 */
export async function writeTextWithPermission(
    filePath: string,
    content: string,
    execElevated: ElevatedExec,
    allowElevation = true,
    osImpl: ElevationOs = os,
    fseImpl: Pick<ElevationFse, 'writeFile'> = fse
): Promise<void> {
    try {
        await fseImpl.writeFile(filePath, content, { encoding: 'utf-8' });
        return;
    } catch (error) {
        const code = (error as NodeJS.ErrnoException).code;
        if (!allowElevation || (code !== 'EACCES' && code !== 'EPERM')) { throw error; }
    }
    // Elevate one concrete copy, preserving the installation directory ACL.
    const temporary = path.join(osImpl.tmpdir(), `wallpaper-studio-${crypto.randomBytes(12).toString('hex')}.tmp`);
    try {
        await fs.promises.writeFile(temporary, content, { encoding: 'utf8', mode: 0o644, flag: 'wx' });
        if (osImpl.type() === SystemType.WINDOWS) {
            const literal = (value: string) => `'${value.replace(/'/g, "''")}'`;
            const script = `Copy-Item -LiteralPath ${literal(temporary)} -Destination ${literal(filePath)} -Force -ErrorAction Stop`;
            const encoded = Buffer.from(script, 'utf16le').toString('base64');
            await execElevated(`powershell.exe -NoProfile -NonInteractive -EncodedCommand ${encoded}`);
        } else {
            await execElevated(`cp -f ${quoteShellPath(temporary, osImpl)} ${quoteShellPath(filePath, osImpl)}`);
        }
    } finally {
        try { await fs.promises.unlink(temporary); } catch { /* Already removed or unavailable. */ }
    }
}

export async function removeFileWithElevation(
    filePath: string,
    execElevated: ElevatedExec,
    osImpl: Pick<typeof os, 'type'> = os,
    fseImpl: Pick<ElevationFse, 'remove'> = fse
): Promise<void> {
    try {
        await fseImpl.remove(filePath);
        return;
    } catch {
        // Elevate only deletion of this generated file; preserve directory ACLs.
    }
    if (osImpl.type() === SystemType.WINDOWS) {
        await execElevated(`del ${quoteWinPath(filePath)}`);
    } else {
        await execElevated(`rm ${quotePosixPath(filePath)}`);
    }
}

export async function imageFileToDataUri(filePath: string, signal?: AbortSignal): Promise<string> {
    const ext = path.extname(filePath).slice(1).toLowerCase();
    const mime = ext === 'svg' ? 'svg+xml' : ext === 'jpg' ? 'jpeg' : (ext || 'png');
    const imageBuffer = await fs.promises.readFile(path.resolve(filePath), { signal });
    return `data:image/${mime};base64,${imageBuffer.toString('base64')}`;
}
