import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { EventEmitter } from "node:events";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname as dirnamePath, join as joinPath, resolve as resolvePath } from "node:path";

import type { ConfigEnv, Plugin, UserConfig, ViteDevServer } from "vite";

import { AssetPaths } from "#voltis/modules/View/Assets/AssetPaths";
import { InvalidVitePluginOptionsError } from "#voltis/modules/View/Vite/Errors/InvalidVitePluginOptionsError";
import { ServerImportInBrowserCodeError } from "#voltis/modules/View/Vite/Errors/ServerImportInBrowserCodeError";
import { UnusableDevelopmentServerAddressError } from "#voltis/modules/View/Vite/Errors/UnusableDevelopmentServerAddressError";
import { voltis } from "#voltis/modules/View/Vite/Helpers/voltis";

/**
 * The address the plugin gives Vite's development server is written
 * into the hot file, and from there into every page's tags and content
 * security policy. A config naming port 0 asks Vite for any free port,
 * so no page could be pointed at the server, and the plugin refuses it
 * as the development server starts. A build and a preview start no
 * development server, so a port they never use does not stop them.
 */
const ENTRIES = ["shared/resources/main.ts"];

const STARTING_DEVELOPMENT_SERVER: ConfigEnv = { command: "serve", mode: "development" };
const BUILDING: ConfigEnv = { command: "build", mode: "production" };
const PREVIEWING: ConfigEnv = { command: "serve", mode: "production", isPreview: true };

/** What the plugin's config hook merges over `userConfig`, called as Vite calls it. */
function configFrom(plugin: Plugin, userConfig: UserConfig, environment: ConfigEnv): UserConfig
{
    const configHook = plugin.config;

    if (typeof configHook !== "function")
    {
        throw new Error("The plugin was expected to have a config hook written as a function.");
    }

    return configHook.call(undefined as never, userConfig, environment) as UserConfig;
}

function refusalFrom(work: () => unknown): unknown
{
    try
    {
        work();
    }
    catch (thrown)
    {
        return thrown;
    }

    throw new Error("The work was expected to throw.");
}

const ORIGIN = "http://localhost:5173";

/** A stand-in for Vite's development server: an HTTP server that emits as Vite's does, and the parts of the server the plugin reads. */
type ScriptedViteServer = {
    readonly server: ViteDevServer;
    readonly httpServer: EventEmitter;
    readonly reloads: unknown[];
    readonly infoLines: string[];
};

/** A process listener the plugin registered, by the event it listens for. */
type RecordedProcessListener = {
    readonly event: string;
    readonly listener: () => void;
};

function scriptedViteServer(
    root: string,
    options: { readonly middlewareMode?: boolean; readonly origin?: string | undefined } = {}
): ScriptedViteServer
{
    const httpServer = new EventEmitter();
    const reloads: unknown[] = [];
    const infoLines: string[] = [];
    const origin = "origin" in options ? options.origin : ORIGIN;
    const server = {
        httpServer: options.middlewareMode === true ? null : httpServer,
        config: {
            root: root,
            server: { origin: origin },
            logger: {
                info: function (line: string): void
                {
                    infoLines.push(line);
                },
                warn: function (line: string): void
                {
                    infoLines.push(line);
                },
            },
        },
        environments: {
            client: {
                hot: {
                    send: function (payload: unknown): void
                    {
                        reloads.push(payload);
                    },
                },
            },
        },
    };

    return { server: server as unknown as ViteDevServer, httpServer: httpServer, reloads: reloads, infoLines: infoLines };
}

/**
 * Run the plugin's `configureServer` hook against `scripted`, recording
 * the listeners it puts on the process instead of registering them, so
 * a case can call each one without ending the test runner.
 */
function configureServer(plugin: Plugin, scripted: ScriptedViteServer): readonly RecordedProcessListener[]
{
    const recordedListeners: RecordedProcessListener[] = [];
    const onceSpy = spyOn(process, "once").mockImplementation(((event: string, listener: () => void) =>
    {
        recordedListeners.push({ event: event, listener: listener });

        return process;
    }) as never);

    try
    {
        (plugin.configureServer as (server: ViteDevServer) => void)(scripted.server);
    }
    finally
    {
        onceSpy.mockRestore();
    }

    return recordedListeners;
}

function listenerFor(recordedListeners: readonly RecordedProcessListener[], event: string): () => void
{
    const recorded = recordedListeners.find((candidate) => candidate.event === event);

    if (recorded === undefined)
    {
        throw new Error(`The plugin was expected to listen for ${event} on the process.`);
    }

    return recorded.listener;
}

/** Wait until `condition` holds, for at most `timeoutMs`. */
async function eventually(condition: () => boolean, timeoutMs: number = 2_000): Promise<void>
{
    const deadline = performance.now() + timeoutMs;

    while (condition() === false && performance.now() < deadline)
    {
        await Bun.sleep(10);
    }
}

/**
 * Write the marker until the watcher reports it, which `scripted`
 * shows as its first reload. A watcher just opened can miss a write
 * made at once after it, so each case starts from one known to be
 * watching.
 */
async function writeMarkerUntilWatched(markerPath: string, scripted: ScriptedViteServer): Promise<void>
{
    const deadline = performance.now() + 3_000;

    while (scripted.reloads.length === 0 && performance.now() < deadline)
    {
        writeFileSync(markerPath, "watching\n");
        await eventually(() => scripted.reloads.length > 0, 250);
    }

    if (scripted.reloads.length === 0)
    {
        throw new Error("The plugin's watcher never reported a write of the reload marker.");
    }

    // Until every write made here has been reported, so the next write
    // starts a window of its own and no reload of these lands after.
    await untilWatcherIsQuiet(scripted);
    scripted.reloads.length = 0;
    scripted.infoLines.length = 0;
}

/**
 * Wait until `scripted` has sent no reload for `quietMs`, for at most
 * `timeoutMs`. A watcher reports a write some time after it is made, and
 * later on a loaded machine, so a fixed pause can end before a write's
 * reload arrives and let that reload be counted with the next case's.
 */
async function untilWatcherIsQuiet(scripted: ScriptedViteServer, quietMs: number = 300, timeoutMs: number = 3_000): Promise<void>
{
    const deadline = performance.now() + timeoutMs;
    let reloadCountSeen = scripted.reloads.length;
    let quietSinceMs = performance.now();

    while (performance.now() - quietSinceMs < quietMs && performance.now() < deadline)
    {
        await Bun.sleep(20);

        if (scripted.reloads.length !== reloadCountSeen)
        {
            reloadCountSeen = scripted.reloads.length;
            quietSinceMs = performance.now();
        }
    }
}

/** The resolution the plugin's import check hands back: what the rest of Vite's resolving found, or nothing. */
type ResolvedImport = { readonly id: string } | null;

type ResolveIdHandler = (
    this: unknown,
    importedPath: string,
    importerFile: string | undefined,
    resolveOptions: Readonly<Record<string, unknown>>
) => Promise<ResolvedImport>;

function resolveIdHandlerOf(plugin: Plugin): ResolveIdHandler
{
    const resolveId = plugin.resolveId as { readonly order: string; readonly handler: ResolveIdHandler };

    return resolveId.handler;
}

/** A call of `this.resolve()` the plugin made: what it asked for, and with which options. */
type RecordedResolveCall = {
    readonly importedPath: string;
    readonly importerFile: string | undefined;
    readonly resolveOptions: Readonly<Record<string, unknown>>;
};

/**
 * The `this` Vite gives the plugin's `resolveId` hook: the environment's
 * consumer and root, and a `resolve()` that stands in for the rest of
 * Vite's resolving by answering `resolvedFile`, recording each call.
 */
function resolveContextFor(consumer: string, resolvedFile: string | null): { readonly context: unknown; readonly calls: RecordedResolveCall[] }
{
    const calls: RecordedResolveCall[] = [];
    const context = {
        environment: { config: { consumer: consumer, root: "/app" } },
        resolve: async function (importedPath: string, importerFile: string | undefined, resolveOptions: Readonly<Record<string, unknown>>): Promise<ResolvedImport>
        {
            calls.push({ importedPath: importedPath, importerFile: importerFile, resolveOptions: resolveOptions });

            return resolvedFile === null ? null : { id: resolvedFile };
        },
    };

    return { context: context, calls: calls };
}

describe("the development server's address", () =>
{
    test("a config naming port 0 is refused as the development server starts, naming the address and why", () =>
    {
        const refusal = refusalFrom(() => configFrom(voltis({ entries: ENTRIES }), { server: { port: 0 } }, STARTING_DEVELOPMENT_SERVER));

        expect(refusal).toBeInstanceOf(UnusableDevelopmentServerAddressError);
        expect((refusal as UnusableDevelopmentServerAddressError).address).toBe("http://localhost:0");
        expect((refusal as Error).message).toBe(
            "The Vite development server's address, \"http://localhost:0\", names port 0, which asks for any free port " +
            "and is never the port a server listens on. Give it a fixed port with `server.port` in vite.config.ts, " +
            "or with --port, such as 5173."
        );
    });

    test("a port past the highest is refused as the development server starts, for not making a URL", () =>
    {
        const refusal = refusalFrom(() => configFrom(voltis({ entries: ENTRIES }), { server: { port: 65_536 } }, STARTING_DEVELOPMENT_SERVER));

        expect(refusal).toBeInstanceOf(UnusableDevelopmentServerAddressError);
        expect((refusal as Error).message).toContain("\"http://localhost:65536\", is not a URL.");
    });

    test.each([
        ["a build", BUILDING],
        ["a preview", PREVIEWING],
    ])("a config naming port 0 does not stop %s, which starts no development server", (_label, environment) =>
    {
        expect(() => configFrom(voltis({ entries: ENTRIES }), { server: { port: 0 } }, environment)).not.toThrow();
    });

    test.each([
        ["the port the config names", { server: { port: 5183 } }, "http://localhost:5183"],
        ["Vite's own port, when the config names none", {}, "http://localhost:5173"],
        ["https, when the config turns it on", { server: { port: 5183, https: {} } }, "https://localhost:5183"],
    ])("the development server is given %s", (_label, userConfig: UserConfig, origin) =>
    {
        const merged = configFrom(voltis({ entries: ENTRIES }), userConfig, STARTING_DEVELOPMENT_SERVER);

        expect(merged.server?.origin).toBe(origin);
        expect(merged.server?.strictPort).toBe(true);
    });

    test("a devServerUrl naming port 0 is refused when the plugin is made, as any address that is not one a page can load from is", () =>
    {
        const refusal = refusalFrom(() => voltis({ entries: ENTRIES, devServerUrl: "http://localhost:0" }));

        expect(refusal).toBeInstanceOf(InvalidVitePluginOptionsError);
        expect((refusal as Error).message).toBe(
            "voltis() in vite.config.ts was given options it cannot use: `devServerUrl` names port 0, which asks for any free port " +
            "and is never the port a server listens on."
        );
    });

    test("with a devServerUrl, pages load from that address, so the port Vite listens on is not checked", () =>
    {
        const plugin = voltis({ entries: ENTRIES, devServerUrl: "https://vite.example.test" });
        const merged = configFrom(plugin, { server: { port: 0 } }, STARTING_DEVELOPMENT_SERVER);

        expect(merged.server?.origin).toBe("https://vite.example.test");
    });
});

describe("the plugin's options", () =>
{
    const PROBLEM_PREFIX = "voltis() in vite.config.ts was given options it cannot use: ";
    const NO_ENTRIES = "`entries` must list at least one file a page loads, each as a path from the application's root, " +
        "such as [\"shared/resources/main.ts\"].";

    test.each([
        ["nothing", undefined, "it takes an object with the application's entries, and was given undefined."],
        ["null", null, "it takes an object with the application's entries, and was given null."],
        ["a number", 5, "it takes an object with the application's entries, and was given a number."],
        ["text", "shared/resources/main.ts", "it takes an object with the application's entries, and was given text."],
        ["no entries", {}, NO_ENTRIES],
        ["an empty list of entries", { entries: [] }, NO_ENTRIES],
        ["entries as text", { entries: "shared/resources/main.ts" }, NO_ENTRIES],
        ["an entry starting ./", { entries: ["./shared/resources/main.ts"] }, "the entry \"./shared/resources/main.ts\" is not a path from the application's root. Write it as \"shared/resources/main.ts\": no leading \"./\" or \"/\", and no \"..\"."],
        ["an absolute entry", { entries: ["/shared/resources/main.ts"] }, "the entry \"/shared/resources/main.ts\" is not a path from the application's root. Write it as \"shared/resources/main.ts\": no leading \"./\" or \"/\", and no \"..\"."],
        ["an entry that is not text", { entries: ["shared/resources/main.ts", 5] }, "the entry a number is not a path from the application's root. Write it as \"shared/resources/main.ts\": no leading \"./\" or \"/\", and no \"..\"."],
        ["a devServerUrl that is not text", { entries: ENTRIES, devServerUrl: 5 }, "`devServerUrl` must be text, such as \"http://localhost:5173\", and was given a number."],
        ["an empty devServerUrl", { entries: ENTRIES, devServerUrl: "" }, "`devServerUrl` is empty."],
        ["a devServerUrl with no scheme", { entries: ENTRIES, devServerUrl: "localhost:5173" }, "`devServerUrl` does not start with http:// or https://."],
        ["a devServerUrl with a path", { entries: ENTRIES, devServerUrl: "http://localhost:5173/app" }, "`devServerUrl` holds a path after the port."],
    ])("%s is refused, saying why", (_label, options, problem) =>
    {
        const refusal = refusalFrom(() => voltis(options as never));

        expect(refusal).toBeInstanceOf(InvalidVitePluginOptionsError);
        expect((refusal as Error).message).toBe(`${PROBLEM_PREFIX}${problem}`);
        expect((refusal as InvalidVitePluginOptionsError).code).toBe("view-invalid-vite-plugin-options");
    });

    test("a devServerUrl with a closing slash is taken as the address without it", () =>
    {
        const merged = configFrom(voltis({ entries: ENTRIES, devServerUrl: "https://vite.example.test:8443/" }), {}, STARTING_DEVELOPMENT_SERVER);

        expect(merged.server?.origin).toBe("https://vite.example.test:8443");
    });

    test("the entries are copied when the plugin is made, so a list changed afterwards changes nothing", () =>
    {
        const entries = ["shared/resources/main.ts"];
        const plugin = voltis({ entries: entries });

        entries.push("shared/resources/other.ts");

        expect(configFrom(plugin, {}, BUILDING).build?.rolldownOptions?.input).toEqual(["shared/resources/main.ts"]);
    });
});

describe("what the plugin sets", () =>
{
    test("for a build: the build folder, a manifest, the entries, no public folder of Vite's own, and files addressed under /build/", () =>
    {
        const merged = configFrom(voltis({ entries: ENTRIES }), { root: "/srv/shop" }, BUILDING);

        expect(merged.base).toBe("/build/");
        expect(merged.publicDir).toBe(false);
        expect(merged.build).toEqual({ manifest: true, outDir: AssetPaths.BUILD_FOLDER, rolldownOptions: { input: ENTRIES } });
        expect(merged.resolve?.alias).toEqual({ "@modules": "/srv/shop/modules", "@shared": "/srv/shop/shared" });
    });

    test("for the development server: files addressed from the root, and the address fixed", () =>
    {
        const merged = configFrom(voltis({ entries: ENTRIES }), { root: "/srv/shop" }, STARTING_DEVELOPMENT_SERVER);

        expect(merged.base).toBe("/");
        expect(merged.server).toEqual({ origin: ORIGIN, strictPort: true });
    });

    test("the aliases are joined to the working folder when the config names no root, and to a relative root resolved from it", () =>
    {
        const unrooted = configFrom(voltis({ entries: ENTRIES }), {}, BUILDING);
        const relative = configFrom(voltis({ entries: ENTRIES }), { root: "apps/shop" }, BUILDING);

        expect((unrooted.resolve?.alias as Record<string, string>)["@modules"]).toBe(joinPath(process.cwd(), "modules"));
        expect((relative.resolve?.alias as Record<string, string>)["@shared"]).toBe(joinPath(resolvePath("apps/shop"), "shared"));
    });

    test("the plugin is named voltis", () =>
    {
        expect(voltis({ entries: ENTRIES }).name).toBe("voltis");
    });

    test("worker builds, which Vite runs with only the plugins worker.plugins names, are given the guard", async () =>
    {
        const workerPlugins = configFrom(voltis({ entries: ENTRIES }), {}, BUILDING).worker?.plugins;

        expect(typeof workerPlugins).toBe("function");

        const plugins = await (workerPlugins as () => Promise<Plugin[]> | Plugin[])();

        expect(plugins.map((plugin) => plugin.name)).toEqual(["voltis:worker-guard"]);
    });

    test("the plugin carries the guard's checks of new URL(…, import.meta.url) and of the files the build writes", () =>
    {
        const plugin = voltis({ entries: ENTRIES });

        expect(typeof (plugin.transform as { readonly handler: unknown }).handler).toBe("function");
        expect(typeof plugin.generateBundle).toBe("function");
    });

    describe("its import check", () =>
    {
        const BROWSER_FILE = "/app/shared/resources/main.ts";

        test("is ordered ahead of Vite's own resolving", () =>
        {
            expect((voltis({ entries: ENTRIES }).resolveId as { readonly order: string }).order).toBe("pre");
        });

        test("refuses server code as it is written, before anything is resolved", async () =>
        {
            const { context, calls } = resolveContextFor("client", "/app/node_modules/some-package/index.js");

            await expect(resolveIdHandlerOf(voltis({ entries: ENTRIES })).call(context, "node:fs", BROWSER_FILE, {})).rejects.toThrow(ServerImportInBrowserCodeError);
            expect(calls).toEqual([]);
        });

        test("refuses an import that reaches a file only the server reads, however it was written", async () =>
        {
            const { context } = resolveContextFor("client", "/app/config/auth.ts");

            await expect(resolveIdHandlerOf(voltis({ entries: ENTRIES })).call(context, "../../config/auth", BROWSER_FILE, {})).rejects.toThrow(
                "\"shared/resources/main.ts\" imports \"../../config/auth\", the app's configuration file \"config/auth.ts\"."
            );
        });

        test("hands back the resolution the rest of Vite's resolving found, which it asked for without itself and with Vite's own options", async () =>
        {
            const { context, calls } = resolveContextFor("client", "/app/node_modules/vue/index.js");

            const resolution = await resolveIdHandlerOf(voltis({ entries: ENTRIES })).call(context, "vue", BROWSER_FILE, { isEntry: false });

            expect(resolution).toEqual({ id: "/app/node_modules/vue/index.js" });
            expect(calls).toEqual([{ importedPath: "vue", importerFile: BROWSER_FILE, resolveOptions: { isEntry: false, skipSelf: true } }]);
        });

        test("hands back nothing when nothing resolves, so Vite reports the import it could not find", async () =>
        {
            const { context } = resolveContextFor("client", null);

            expect(await resolveIdHandlerOf(voltis({ entries: ENTRIES })).call(context, "./Missing.vue", BROWSER_FILE, {})).toBeNull();
        });

        test("leaves the server's own imports alone: it neither checks nor resolves them", async () =>
        {
            const { context, calls } = resolveContextFor("server", "/app/config/auth.ts");

            expect(await resolveIdHandlerOf(voltis({ entries: ENTRIES })).call(context, "node:fs", BROWSER_FILE, {})).toBeNull();
            expect(await resolveIdHandlerOf(voltis({ entries: ENTRIES })).call(context, "../../config/auth", BROWSER_FILE, {})).toBeNull();
            expect(calls).toEqual([]);
        });
    });
});

describe("the hot file", () =>
{
    let applicationRoot: string;
    let hotFilePath: string;
    const scriptedServers: ScriptedViteServer[] = [];

    beforeEach(() =>
    {
        applicationRoot = mkdtempSync(joinPath(tmpdir(), "voltis-vite-plugin-hot-"));
        hotFilePath = new AssetPaths(applicationRoot).hotFile;
    });

    afterEach(() =>
    {
        for (const scripted of scriptedServers.splice(0))
        {
            scripted.httpServer.emit("close");
        }

        rmSync(applicationRoot, { recursive: true, force: true });
    });

    function started(options?: { readonly middlewareMode?: boolean; readonly origin?: string | undefined }): {
        readonly scripted: ScriptedViteServer;
        readonly processListeners: readonly RecordedProcessListener[];
    }
    {
        const scripted = scriptedViteServer(applicationRoot, options);

        scriptedServers.push(scripted);

        return { scripted: scripted, processListeners: configureServer(voltis({ entries: ENTRIES }), scripted) };
    }

    test("is written with the development server's address once it is listening, and not before", () =>
    {
        const { scripted } = started();

        expect(existsSync(hotFilePath)).toBe(false);

        scripted.httpServer.emit("listening");

        expect(readFileSync(hotFilePath, "utf-8")).toBe(ORIGIN);
    });

    test("is removed when Vite closes the server, as it does on SIGTERM and before a restart, and the process's listeners are taken off", () =>
    {
        const { scripted, processListeners } = started();

        scripted.httpServer.emit("listening");

        const offSpy = spyOn(process, "off").mockImplementation((() => process) as never);

        try
        {
            scripted.httpServer.emit("close");

            expect(existsSync(hotFilePath)).toBe(false);
            expect(offSpy.mock.calls.map((call) => [call[0], call[1]])).toEqual(processListeners.map((recorded) => [recorded.event, recorded.listener]));
        }
        finally
        {
            offSpy.mockRestore();
        }
    });

    test("listens for the process's exit, SIGINT and SIGHUP, and only once each", () =>
    {
        const { processListeners } = started();

        expect(processListeners.map((recorded) => recorded.event)).toEqual(["exit", "SIGINT", "SIGHUP"]);
    });

    test("is removed when the process exits for any other reason", () =>
    {
        const { scripted, processListeners } = started();

        scripted.httpServer.emit("listening");
        listenerFor(processListeners, "exit")();

        expect(existsSync(hotFilePath)).toBe(false);
    });

    test.each([
        ["Ctrl+C", "SIGINT", 130],
        ["a closed terminal", "SIGHUP", 129],
    ])("%s ends the process with the shell's code for the signal, which runs the exit listener that removes the file", (_label, signal, exitCode) =>
    {
        const { processListeners } = started();
        const exitSpy = spyOn(process, "exit").mockImplementation((() => undefined) as never);

        try
        {
            listenerFor(processListeners, signal)();

            expect(exitSpy.mock.calls).toEqual([[exitCode]]);
        }
        finally
        {
            exitSpy.mockRestore();
        }
    });

    test("a server in middleware mode, which has no HTTP server of its own, writes no hot file and listens to nothing on the process", () =>
    {
        const { processListeners } = started({ middlewareMode: true });

        expect(processListeners).toEqual([]);
        expect(existsSync(dirnamePath(hotFilePath))).toBe(false);
    });

    test("a server with no address writes no hot file and listens to nothing on the process", () =>
    {
        const { scripted, processListeners } = started({ origin: undefined });

        scripted.httpServer.emit("listening");

        expect(processListeners).toEqual([]);
        expect(existsSync(hotFilePath)).toBe(false);
    });
});

describe("the reload after the Voltis server restarts", () =>
{
    let applicationRoot: string;
    let markerPath: string;
    const scriptedServers: ScriptedViteServer[] = [];

    beforeEach(() =>
    {
        applicationRoot = mkdtempSync(joinPath(tmpdir(), "voltis-vite-plugin-reload-"));
        markerPath = new AssetPaths(applicationRoot).reloadMarkerFile;
    });

    afterEach(() =>
    {
        for (const scripted of scriptedServers.splice(0))
        {
            scripted.httpServer.emit("close");
        }

        rmSync(applicationRoot, { recursive: true, force: true });
    });

    function startedServer(options?: { readonly middlewareMode?: boolean }): ScriptedViteServer
    {
        const scripted = scriptedViteServer(applicationRoot, options);

        scriptedServers.push(scripted);
        configureServer(voltis({ entries: ENTRIES }), scripted);

        return scripted;
    }

    test("several writes of the marker inside the window send one full reload of the open pages, and say so in Vite's log", async () =>
    {
        const scripted = startedServer();

        await writeMarkerUntilWatched(markerPath, scripted);

        // The burst starts by making the file, as the first restart does:
        // Linux reports that one write twice, as made and as changed, which
        // only the window turns into one reload.
        rmSync(markerPath);
        await untilWatcherIsQuiet(scripted);
        scripted.reloads.length = 0;
        writeFileSync(markerPath, "1\n");
        writeFileSync(markerPath, "2\n");
        writeFileSync(markerPath, "3\n");

        await eventually(() => scripted.reloads.length > 0);

        // Past a second timer's window, which a reload per report would arm.
        await Bun.sleep(100);

        expect(scripted.reloads).toEqual([{ type: "full-reload" }]);
        expect(scripted.infoLines).toEqual(["page reload: the Voltis server restarted"]);
    });

    test("a write after the window sends a reload of its own", async () =>
    {
        const scripted = startedServer();

        await writeMarkerUntilWatched(markerPath, scripted);
        writeFileSync(markerPath, "1\n");
        await eventually(() => scripted.reloads.length === 1);
        await Bun.sleep(100);
        writeFileSync(markerPath, "2\n");
        await eventually(() => scripted.reloads.length === 2);

        expect(scripted.reloads.length).toBe(2);
    });

    test("removing the marker reloads nothing", async () =>
    {
        const scripted = startedServer();

        await writeMarkerUntilWatched(markerPath, scripted);
        rmSync(markerPath);
        await Bun.sleep(200);

        expect(scripted.reloads).toEqual([]);
    });

    test("once the HTTP server closes, the marker is no longer watched", async () =>
    {
        const scripted = startedServer();

        await writeMarkerUntilWatched(markerPath, scripted);
        scripted.httpServer.emit("close");
        writeFileSync(markerPath, "1\n");
        await Bun.sleep(200);

        expect(scripted.reloads).toEqual([]);
    });

    test("a reload waiting in the window when the HTTP server closes is not sent", async () =>
    {
        const scripted = startedServer();

        await writeMarkerUntilWatched(markerPath, scripted);

        const timerSpy = spyOn(globalThis, "setTimeout");

        try
        {
            writeFileSync(markerPath, "1\n");

            // The watcher has seen the write once the window's timer is set.
            await eventually(() => timerSpy.mock.calls.some((call) => call[1] === 50));
            expect(timerSpy.mock.calls.some((call) => call[1] === 50)).toBe(true);

            scripted.httpServer.emit("close");
            await Bun.sleep(150);

            expect(scripted.reloads).toEqual([]);
        }
        finally
        {
            timerSpy.mockRestore();
        }
    });

    test("a server in middleware mode watches nothing, since another server owns the pages' reloading", () =>
    {
        startedServer({ middlewareMode: true });

        expect(existsSync(dirnamePath(markerPath))).toBe(false);
    });
});
