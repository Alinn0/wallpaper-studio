export interface AssetUrlResolverOptions {
    fileNameVar: string;
    workbenchJsNameVar: string;
    relativePathVar: string;
    desktopUrlVar: string;
    resolverName: string;
    logLabel: string;
}

/**
 * Generates browser-side URL resolution helpers shared by the workbench bootstrap
 * and dynamic runtime so both resolve sibling CSS/JS assets identically.
 */
export function createAssetUrlResolverJs(options: AssetUrlResolverOptions): string {
    const {
        fileNameVar,
        workbenchJsNameVar,
        relativePathVar,
        desktopUrlVar,
        resolverName,
        logLabel
    } = options;
    return `
            function withCacheBust(url) {
                const sep = url.indexOf('?') === -1 ? '?' : '&';
                return url + sep + 't=' + Date.now();
            }

            function deriveFromScript() {
                if (typeof document === 'undefined') {
                    return undefined;
                }

                const buildFromSrc = (src) => {
                    try {
                        return new URL(${fileNameVar}, src).toString();
                    } catch (error) {
                        console.error('[WallpaperStudio] ${logLabel} script URL resolve error:', error);
                        return undefined;
                    }
                };

                const current = document.currentScript;
                if (current && current.src) {
                    const candidate = buildFromSrc(current.src);
                    if (candidate) {
                        return candidate;
                    }
                }

                const scripts = document.getElementsByTagName ? document.getElementsByTagName('script') : [];
                for (let i = scripts.length - 1; i >= 0; i--) {
                    const tag = scripts[i];
                    if (tag && tag.src && tag.src.indexOf(${workbenchJsNameVar}) !== -1) {
                        const candidate = buildFromSrc(tag.src);
                        if (candidate) {
                            return candidate;
                        }
                    }
                }

                return undefined;
            }

            function ${resolverName}() {
                const scriptResolved = deriveFromScript();
                if (scriptResolved) {
                    return scriptResolved;
                }

                if (${relativePathVar}) {
                    const bases = [];
                    const monacoEnv = typeof globalThis !== 'undefined' ? globalThis.MonacoEnvironment || {} : {};
                    if (monacoEnv.baseUrl) {
                        bases.push(monacoEnv.baseUrl);
                    }
                    if (monacoEnv.appOrigin) {
                        bases.push(monacoEnv.appOrigin);
                    }
                    if (typeof document !== 'undefined' && document.baseURI) {
                        bases.push(document.baseURI);
                    }
                    if (typeof window !== 'undefined' && window.location) {
                        const { origin, href } = window.location;
                        if (origin) {
                            bases.push(origin + '/');
                        }
                        if (href) {
                            const slashIndex = href.lastIndexOf('/');
                            if (slashIndex !== -1) {
                                bases.push(href.substring(0, slashIndex + 1));
                            }
                        }
                    }

                    for (const base of bases) {
                        try {
                            return new URL(${relativePathVar}, base).toString();
                        } catch (error) {
                            console.error('[WallpaperStudio] ${logLabel} base URL failed:', error);
                        }
                    }

                    if (!${relativePathVar}.startsWith('http')) {
                        try {
                            return new URL(${relativePathVar}, '/').toString();
                        } catch (error) {
                            console.error('[WallpaperStudio] ${logLabel} relative URL failed:', error);
                        }
                    }
                }

                return ${desktopUrlVar};
            }
    `;
}
