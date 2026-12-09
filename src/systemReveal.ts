import * as fs from 'fs';
import * as path from 'path';
import { pathToFileURL } from 'url';
import { spawn } from 'child_process';

export interface SystemRevealHost {
    openPath(fsPath: string): PromiseLike<unknown> | Promise<unknown>;
    toFileUri?(fsPath: string): string;
}

/** 平台相关的「在资源管理器中选中文件」。返回 false 表示该平台没有可用手段。 */
function launchSystemReveal(resolved: string, toFileUri?: (fsPath: string) => string): Promise<boolean> {
    return new Promise<boolean>(resolve => {
        const platform = process.platform;
        let command: string;
        let args: string[];
        if (platform === 'win32') {
            command = 'explorer.exe';
            // explorer 对 /select 的解析要求路径带引号且紧跟逗号。
            args = [`/select,"${resolved}"`];
        } else if (platform === 'darwin') {
            command = 'open';
            args = ['-R', resolved];
        } else {
            command = 'dbus-send';
            const fileUri = toFileUri ? toFileUri(resolved) : pathToFileURL(resolved).toString();
            args = [
                '--session', '--print-reply', '--dest=org.freedesktop.FileManager1',
                '--type=method_call',
                '/org/freedesktop/FileManager1',
                'org.freedesktop.FileManager1.ShowItems',
                `array:string:${fileUri}`,
                'string:""'
            ];
        }
        try {
            const child = spawn(command, args, {
                detached: true,
                stdio: 'ignore',
                windowsVerbatimArguments: platform === 'win32'
            });
            let settled = false;
            const done = (value: boolean) => {
                if (settled) { return; }
                settled = true;
                resolve(value);
            };
            child.on('error', () => done(false));
            child.on('exit', code => {
                // explorer.exe 成功时也返回 1，不能按退出码判断；只要进程起来了就算成功。
                done(platform === 'win32' ? true : code === 0);
            });
            child.unref();
            // Linux 上 dbus 可能长时间不退出，给个短超时避免卡住调用方。
            setTimeout(() => done(platform !== 'linux'), 1500);
        } catch {
            resolve(false);
        }
    });
}

/**
 * 在系统文件资源管理器中定位壁纸文件或打开所在目录。
 * 返回空串/undefined 表示成功，否则返回可供 UI 展示的失败提示。
 */
export async function revealPathInSystemExplorer(target: string, host: SystemRevealHost): Promise<string | undefined> {
    const resolved = path.normalize(target);
    if (!fs.existsSync(resolved)) {
        return `文件不存在，无法打开所在位置：${resolved}`;
    }
    const isDirectory = fs.statSync(resolved).isDirectory();

    if (isDirectory) {
        try {
            await host.openPath(resolved);
            return undefined;
        } catch (error) {
            console.warn('[WallpaperStudio] Failed to open folder:', error);
        }
    } else {
        try {
            const launched = await launchSystemReveal(resolved, host.toFileUri);
            if (launched) { return undefined; }
        } catch (error) {
            console.warn('[WallpaperStudio] System reveal failed:', error);
        }
    }

    // 最后兜底：打开所在目录，至少能定位到文件旁边。
    try {
        await host.openPath(path.dirname(resolved));
        return undefined;
    } catch (error) {
        console.warn('[WallpaperStudio] Failed to open containing folder:', error);
    }
    return `无法打开所在位置：${resolved}`;
}
