import { existsSync, mkdirSync, rmSync, watch, writeFileSync } from "node:fs";
import { basename as basenamePath, dirname as dirnamePath, join as joinPath, resolve as resolvePath } from "node:path";

import type { ConfigEnv, Plugin, UserConfig, ViteDevServer } from "vite";

import { AssetPaths } from "#voltis/modules/View/Assets/AssetPaths";
import { FrontEndDevelopmentServerOrigin } from "#voltis/modules/View/Assets/FrontEndDevelopmentServerOrigin";
import { RelativeAssetPath } from "#voltis/modules/View/Assets/RelativeAssetPath";
import { ValueKind } from "#voltis/modules/View/Errors/ValueKind";
import { BrowserImportGuard } from "#voltis/modules/View/Vite/BrowserImportGuard";
import { InvalidVitePluginOptionsError } from "#voltis/modules/View/Vite/Errors/InvalidVitePluginOptionsError";
import { UnusableDevelopmentServerAddressError } from "#voltis/modules/View/Vite/Errors/UnusableDevelopmentServerAddressError";
import type { VoltisVitePluginOptions } from "#voltis/modules/View/Vite/Types/VoltisVitePluginOptions";

/**
 * The Vite plugin that fits an application's front end to its Voltis
 * server. It runs inside Vite, never inside the application.
 *
 * It sets what the two sides must agree on, so an application's
 * `vite.config.ts` names its entries and little else:
 *
 * - **The build** is written to `public/build`, with a manifest, and
 *   its files are addressed under `/build/`, which is where the server
 *   serves that folder from and where a view's `assets()` reads the
 *   manifest.
 * - **`public/`** is the server's folder, so Vite is told it has no
 *   public folder of its own to copy into the build.
 * - **`@modules` and `@shared`** resolve in browser code as they do in
 *   server code.
 * - **The development server** is given a fixed address. A page served
 *   by Voltis loads the front end from it, so files a stylesheet or a
 *   script refers to must be addressed there too, and the port may not
 *   move to the next free one: the address is written into the page
 *   and into its content security policy. A config that names port 0,
 *   which asks for any free port, is refused as the server starts.
 * - **The hot file** holds that address while the development server
 *   runs. It is written when the server starts listening and removed
 *   when it stops, and its presence is how the Voltis server knows to
 *   point pages at the development server.
 * - **The reload marker** is the file the `dev` command writes once the
 *   Voltis server it restarted is listening again. The plugin reloads
 *   every open page each time the file is written, so a page shows a
 *   backend change without a reload by hand.
 * - **The browser's code imports no server code.** Each import Vite
 *   resolves for a page is checked by `BrowserImportGuard`, first as it
 *   is written and then by the file it reaches, so a build, or the
 *   development server, fails on one that would bring server code, or
 *   the app's configuration, environment or start-up files, into the
 *   browser's bundle, naming the file.
 *
 * Each of these is set over whatever the application's own config
 * holds for it, since the server reads the conventions and not the
 * config. The entries and the two aliases are added to any the config
 * has of its own.
 */
export class VoltisVitePlugin
{
    public static readonly displayName: string = "VoltisVitePlugin";

    private static readonly PLUGIN_NAME: string = "voltis";

    /** The port Vite's development server listens on when a config names none. */
    private static readonly DEFAULT_DEVELOPMENT_SERVER_PORT: number = 5173;

    // The exit codes a shell reports for a process ended by a signal:
    // 128 plus the signal's number.
    private static readonly EXIT_CODE_AFTER_HANG_UP: number = 129;
    private static readonly EXIT_CODE_AFTER_INTERRUPT: number = 130;

    /**
     * How long the plugin waits after the reload marker is written
     * before it reloads the pages. One write is reported more than once
     * on some platforms, and the wait makes one reload of them.
     */
    private static readonly RELOAD_COALESCING_WINDOW_MS: number = 50;

    private readonly entries: readonly string[];

    // The address given in the options, or null to use localhost on the
    // development server's port.
    private readonly configuredDevelopmentServerOrigin: string | null;

    public constructor(options: VoltisVitePluginOptions)
    {
        // Typed, but read as unknown: a config file is often plain
        // JavaScript, where nothing has checked what it passes.
        const givenOptions: unknown = options;

        if (typeof givenOptions !== "object" || givenOptions === null)
        {
            throw new InvalidVitePluginOptionsError(
                `it takes an object with the application's entries, and was given ${ValueKind.of(givenOptions)}.`
            );
        }

        const { entries, devServerUrl } = givenOptions as { entries?: unknown; devServerUrl?: unknown };

        this.entries = VoltisVitePlugin.requireEntries(entries);
        this.configuredDevelopmentServerOrigin = VoltisVitePlugin.requireDevelopmentServerOrigin(devServerUrl);
    }

    /** The plugin as Vite takes it, for the `plugins` list of a config. */
    public toVitePlugin(): Plugin
    {
        return {
            name: VoltisVitePlugin.PLUGIN_NAME,
            config: (userConfig, environment) => this.configFor(userConfig, environment),
            configureServer: (developmentServer) =>
            {
                this.publishDevelopmentServer(developmentServer);
                this.reloadPagesOnMarker(developmentServer);
            },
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
        };
    }

    /**
     * What Vite merges over the application's own config. `userConfig`
     * holds the config file and the command line's options together, so
     * a port given as `--port` is the one read here.
     */
    private configFor(userConfig: UserConfig, environment: ConfigEnv): UserConfig
    {
        const applicationRoot = resolvePath(userConfig.root ?? process.cwd());

        return {
            base: environment.command === "build" ? AssetPaths.BUILD_URL_PATH : "/",
            publicDir: false,
            build: {
                manifest: true,
                outDir: AssetPaths.BUILD_FOLDER,
                rolldownOptions: {
                    input: [...this.entries],
                },
            },
            resolve: {
                alias: {
                    "@modules": joinPath(applicationRoot, "modules"),
                    "@shared": joinPath(applicationRoot, "shared"),
                },
            },
            server: {
                origin: this.developmentServerOriginFor(userConfig, environment),
                strictPort: true,
            },
        };
    }

    /**
     * The address pages load the front end from while the development
     * server runs: the `devServerUrl` option, checked when the plugin
     * was made, or localhost on the port the config or `--port` names.
     * That port is checked here as an origin is checked wherever one is
     * read, so a config that names port 0, which asks for any free port,
     * fails before the development server starts. A build and a preview
     * start no development server, so the port is not checked for them.
     */
    private developmentServerOriginFor(userConfig: UserConfig, environment: ConfigEnv): string
    {
        if (this.configuredDevelopmentServerOrigin !== null)
        {
            return this.configuredDevelopmentServerOrigin;
        }

        const scheme = userConfig.server?.https === undefined ? "http" : "https";
        const port = userConfig.server?.port ?? VoltisVitePlugin.DEFAULT_DEVELOPMENT_SERVER_PORT;
        const origin = `${scheme}://localhost:${port}`;
        const startsDevelopmentServer = environment.command === "serve" && environment.isPreview !== true;
        const problem = FrontEndDevelopmentServerOrigin.problemWith(origin);

        if (startsDevelopmentServer && problem !== null)
        {
            throw new UnusableDevelopmentServerAddressError(origin, problem);
        }

        return origin;
    }

    /**
     * Write the hot file when the development server starts listening,
     * and remove it when the server stops, whichever way it stops:
     *
     * - closed by Vite, as it is on a `SIGTERM` and before a restart
     *   after a config change, which closes its HTTP server;
     * - the process exiting for any other reason;
     * - `Ctrl+C` or a closed terminal, which end a process before its
     *   exit work runs unless something listens for the signal, so the
     *   plugin listens and exits, which removes the file.
     *
     * The process's listeners are taken off again when the HTTP server
     * closes, so a restarted server does not leave the old one's behind.
     */
    private publishDevelopmentServer(developmentServer: ViteDevServer): void
    {
        const httpServer = developmentServer.httpServer;
        const developmentServerOrigin = developmentServer.config.server.origin;

        // In middleware mode Vite has no HTTP server of its own, so
        // there is no address of its own for a page to load from.
        if (httpServer === null || developmentServerOrigin === undefined)
        {
            return;
        }

        const hotFilePath = new AssetPaths(developmentServer.config.root).hotFile;

        const writeHotFile = (): void =>
        {
            mkdirSync(dirnamePath(hotFilePath), { recursive: true });
            writeFileSync(hotFilePath, developmentServerOrigin, "utf-8");
        };

        const removeHotFile = (): void =>
        {
            rmSync(hotFilePath, { force: true });
        };

        const exitAfterInterrupt = (): void =>
        {
            process.exit(VoltisVitePlugin.EXIT_CODE_AFTER_INTERRUPT);
        };

        const exitAfterHangUp = (): void =>
        {
            process.exit(VoltisVitePlugin.EXIT_CODE_AFTER_HANG_UP);
        };

        const releaseHotFile = (): void =>
        {
            removeHotFile();
            process.off("exit", removeHotFile);
            process.off("SIGINT", exitAfterInterrupt);
            process.off("SIGHUP", exitAfterHangUp);
        };

        httpServer.once("listening", writeHotFile);
        httpServer.once("close", releaseHotFile);
        process.once("exit", removeHotFile);
        process.once("SIGINT", exitAfterInterrupt);
        process.once("SIGHUP", exitAfterHangUp);
    }

    /**
     * Reload every open page each time the reload marker is written,
     * for as long as the development server's HTTP server is open.
     *
     * The marker's folder is watched, not the file, so the watch holds
     * when the file is not there yet and when it is replaced. The file
     * is never read. Its removal is reported like a write, so the pages
     * are reloaded only while the file is there.
     */
    private reloadPagesOnMarker(developmentServer: ViteDevServer): void
    {
        const httpServer = developmentServer.httpServer;

        // In middleware mode another server owns the pages' reloading.
        if (httpServer === null)
        {
            return;
        }

        const markerPath = new AssetPaths(developmentServer.config.root).reloadMarkerFile;
        const markerFolder = dirnamePath(markerPath);
        const markerFileName = basenamePath(markerPath);

        // Vite's own logger, never the framework's: the plugin runs
        // inside Vite, where the framework's logger is not bound, and
        // its lines belong beside Vite's own.
        const viteLogger = developmentServer.config.logger;
        let reloadTimer: ReturnType<typeof setTimeout> | null = null;

        const reloadPages = (): void =>
        {
            reloadTimer = null;

            if (existsSync(markerPath))
            {
                viteLogger.info("page reload: the Voltis server restarted", { timestamp: true });
                developmentServer.environments.client.hot.send({ type: "full-reload" });
            }
        };

        mkdirSync(markerFolder, { recursive: true });

        const markerWatcher = watch(markerFolder, { persistent: false }, (_eventType, fileName) =>
        {
            if (fileName === markerFileName && reloadTimer === null)
            {
                reloadTimer = setTimeout(reloadPages, VoltisVitePlugin.RELOAD_COALESCING_WINDOW_MS);
            }
        });

        const stopWatchingMarker = (): void =>
        {
            markerWatcher.close();

            if (reloadTimer !== null)
            {
                clearTimeout(reloadTimer);
                reloadTimer = null;
            }
        };

        // Only the error's code is shown: its message holds the folder's
        // path, which is text from outside the process.
        markerWatcher.on("error", (watchError) =>
        {
            const errorCode = (watchError as NodeJS.ErrnoException).code ?? "an error with no code";

            viteLogger.warn(
                `The folder storage/framework can no longer be watched (${errorCode}), so pages are not reloaded ` +
                "after the Voltis server restarts until the Vite development server is started again."
            );
            stopWatchingMarker();
        });

        httpServer.once("close", stopWatchingMarker);
    }

    private static requireEntries(entries: unknown): readonly string[]
    {
        if (Array.isArray(entries) === false || entries.length === 0)
        {
            throw new InvalidVitePluginOptionsError(
                "`entries` must list at least one file a page loads, each as a path from the application's root, " +
                "such as [\"shared/resources/main.ts\"]."
            );
        }

        const invalidEntry = entries.find((entry) => RelativeAssetPath.isValid(entry) === false);

        if (invalidEntry !== undefined)
        {
            throw new InvalidVitePluginOptionsError(
                `the entry ${VoltisVitePlugin.describe(invalidEntry)} is not a path from the application's root. ` +
                "Write it as \"shared/resources/main.ts\": no leading \"./\" or \"/\", and no \"..\"."
            );
        }

        return [...(entries as string[])];
    }

    private static requireDevelopmentServerOrigin(devServerUrl: unknown): string | null
    {
        if (devServerUrl === undefined)
        {
            return null;
        }

        if (typeof devServerUrl !== "string")
        {
            throw new InvalidVitePluginOptionsError(
                `\`devServerUrl\` must be text, such as "http://localhost:5173", and was given ${ValueKind.of(devServerUrl)}.`
            );
        }

        // An address is often written with a closing "/", which says
        // nothing more than the address without it.
        const origin = devServerUrl.endsWith("/") ? devServerUrl.slice(0, -1) : devServerUrl;
        const problem = FrontEndDevelopmentServerOrigin.problemWith(origin);

        if (problem !== null)
        {
            throw new InvalidVitePluginOptionsError(`\`devServerUrl\` ${problem}.`);
        }

        return origin;
    }

    private static describe(entry: unknown): string
    {
        return typeof entry === "string" ? JSON.stringify(entry) : ValueKind.of(entry);
    }
}
