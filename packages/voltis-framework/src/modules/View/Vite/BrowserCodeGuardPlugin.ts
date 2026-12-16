import { dirname as dirnamePath, resolve as resolvePath } from "node:path";

import type { Plugin, Rollup } from "vite";

import { BrowserImportGuard } from "#voltis/modules/View/Vite/BrowserImportGuard";
import type { BrowserCodeGuardHooks } from "#voltis/modules/View/Vite/Types/BrowserCodeGuardHooks";

/**
 * The Vite hooks that run `BrowserImportGuard` wherever Vite bundles the
 * browser's code. The `voltis()` plugin carries them for a page's
 * bundle, and gives Vite a plugin of these hooks alone for its worker
 * builds: Vite bundles each worker a page starts apart from the page,
 * with only the plugins `worker.plugins` names.
 *
 * Each hook checks one way a file reaches the browser's bundle:
 *
 * - **`resolveId`**, ordered ahead of Vite's own resolving, checks each
 *   import as it is written, then runs the rest of the resolving and
 *   checks the file the import reached.
 * - **`transform`** checks the file each `new URL('<path>',
 *   import.meta.url)` names, a worker's entry included. Vite resolves
 *   those itself, without asking any plugin, and writes a small file's
 *   content into the bundle as a `data:` address, which leaves nothing
 *   for the last hook to find. It searches the module's whole text with
 *   the pattern Vite matches the call with, so a call written in a
 *   comment, which Vite passes over, is checked too.
 * - **`generateBundle`** checks every module of every file the build is
 *   about to write, and the file each asset was made from, so a file
 *   only the server reads that Vite brought in by a way the other hooks
 *   do not see still fails the build, before anything is written.
 *
 * Each hook acts only for an environment whose code runs in a browser,
 * never for the server's.
 */
export class BrowserCodeGuardPlugin
{
    public static readonly displayName: string = "BrowserCodeGuardPlugin";

    /** The name of the plugin given to Vite's worker builds. */
    private static readonly WORKER_PLUGIN_NAME: string = "voltis:worker-guard";

    /**
     * A `new URL()` whose first argument is written as text and whose
     * second is `import.meta.url`: the call Vite turns into a file of the
     * build. It is the pattern Vite matches the call with.
     */
    private static readonly ASSET_URL_PATTERN: RegExp =
        /\bnew\s+URL\s*\(\s*('[^']+'|"[^"]+"|`[^`]+`)\s*,\s*import\.meta\.url\s*(?:,\s*)?\)/g;

    /** A cheaper test that a module may hold such a call, which Vite runs before calling the hook. */
    private static readonly ASSET_URL_HINT: RegExp = /\bnew\s+URL\s*\(/;

    /** An address with a scheme of its own (`data:`, `https:`), which names no file of the application. */
    private static readonly ADDRESS_WITH_SCHEME: RegExp = /^[a-z][a-z\d+.-]*:/i;

    /** The hooks, for the plugin of a page's bundle. */
    public static hooks(): BrowserCodeGuardHooks
    {
        return {
            // Ordered first, ahead of Vite's own resolving, which would
            // otherwise find the file and never call a later hook.
            resolveId: {
                order: "pre",
                handler: async function (importedPath, importerFile, resolveOptions)
                {
                    const environmentConfig = this.environment.config;

                    if (environmentConfig.consumer !== "client")
                    {
                        return null;
                    }

                    BrowserImportGuard.check(importedPath, importerFile, environmentConfig.root);

                    // The rest of the resolving is run from here, so the file the
                    // import reaches is checked however the import was written,
                    // and that resolution is the one Vite uses.
                    const resolution = await this.resolve(importedPath, importerFile, { ...resolveOptions, skipSelf: true });

                    if (resolution !== null)
                    {
                        BrowserImportGuard.checkResolvedFile(importedPath, resolution.id, importerFile, environmentConfig.root);
                    }

                    return resolution;
                },
            },
            transform: {
                filter: { code: BrowserCodeGuardPlugin.ASSET_URL_HINT },
                handler: async function (code, moduleId)
                {
                    const environmentConfig = this.environment.config;

                    // A package's own modules are left to the package, as its
                    // imports are.
                    if (environmentConfig.consumer !== "client" || BrowserImportGuard.isApplicationModule(moduleId, environmentConfig.root) === false)
                    {
                        return null;
                    }

                    for (const assetUrl of BrowserCodeGuardPlugin.assetUrlsIn(code))
                    {
                        await BrowserCodeGuardPlugin.checkAssetUrl(this, assetUrl, moduleId, environmentConfig.root);
                    }

                    // The module is checked, never changed.
                    return null;
                },
            },
            generateBundle: function (_outputOptions, bundle)
            {
                const environmentConfig = this.environment.config;

                if (environmentConfig.consumer !== "client")
                {
                    return;
                }

                for (const outputFile of Object.values(bundle))
                {
                    const bundledFiles = outputFile.type === "chunk"
                        ? outputFile.moduleIds
                        : outputFile.originalFileNames.map((originalFileName) => resolvePath(environmentConfig.root, originalFileName));

                    for (const bundledFile of bundledFiles)
                    {
                        BrowserImportGuard.checkBundledFile(bundledFile, outputFile.fileName, environmentConfig.root);
                    }
                }
            },
        };
    }

    /** The plugin Vite's worker builds are given, for the `worker.plugins` the `voltis()` plugin sets. */
    public static forWorkers(): Plugin
    {
        return { name: BrowserCodeGuardPlugin.WORKER_PLUGIN_NAME, ...BrowserCodeGuardPlugin.hooks() };
    }

    /**
     * The address each `new URL(…, import.meta.url)` in `code` names. A
     * template with a `${…}` in it is passed over: Vite turns it into an
     * import of every file it could name, which `resolveId` checks.
     */
    private static assetUrlsIn(code: string): string[]
    {
        const assetUrls: string[] = [];

        for (const match of code.matchAll(BrowserCodeGuardPlugin.ASSET_URL_PATTERN))
        {
            const quotedUrl = match[1] ?? "";

            if (quotedUrl.startsWith("`") && quotedUrl.includes("${"))
            {
                continue;
            }

            assetUrls.push(quotedUrl.slice(1, -1));
        }

        return assetUrls;
    }

    /**
     * Check the file `assetUrl`, named in the module `moduleId`, reaches:
     * as it is written, then as Vite's resolving finds it, and, for a path
     * that starts with `.`, as the file beside the module that Vite reads
     * without resolving it.
     */
    private static async checkAssetUrl(
        pluginContext: Rollup.PluginContext,
        assetUrl: string,
        moduleId: string,
        applicationRoot: string
    ): Promise<void>
    {
        if (BrowserCodeGuardPlugin.ADDRESS_WITH_SCHEME.test(assetUrl))
        {
            return;
        }

        BrowserImportGuard.check(assetUrl, moduleId, applicationRoot);

        if (assetUrl.startsWith("."))
        {
            const fileBesideModule = resolvePath(dirnamePath(BrowserImportGuard.withoutQuery(moduleId)), assetUrl);

            BrowserImportGuard.checkResolvedFile(assetUrl, fileBesideModule, moduleId, applicationRoot);
        }

        const resolution = await pluginContext.resolve(assetUrl, moduleId, { skipSelf: true });

        if (resolution !== null)
        {
            BrowserImportGuard.checkResolvedFile(assetUrl, resolution.id, moduleId, applicationRoot);
        }
    }
}
