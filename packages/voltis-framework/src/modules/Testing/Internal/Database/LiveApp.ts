import { afterEach, beforeEach } from "bun:test";
import { existsSync, mkdirSync, symlinkSync } from "node:fs";
import { join as joinPath } from "node:path";
import { fileURLToPath } from "node:url";

import { getGlobalLogger } from "#voltis/modules/Logging/GlobalLoggerAccessor";
import { LogLevel } from "#voltis/modules/Logging/LogLevel";
import { Application } from "#voltis/modules/System/Application";
import { FixtureComposer } from "#voltis/modules/Testing/Internal/Fixtures/FixtureComposer";
import { CapturingTransport } from "#voltis/modules/Testing/Internal/Logging/LoggingTestHelpers";
import { SubprocessApp } from "#voltis/modules/Testing/Internal/Process/SubprocessApp";
import { resetFrameworkGlobals } from "#voltis/modules/Testing/Internal/System/FrameworkGlobalsReset";
import type { DatabaseConfigShape } from "#voltis/modules/Database/Config/DatabaseConfig";
import type { FixtureOverrides } from "#voltis/modules/Testing/Internal/Fixtures/FixtureComposer";

/**
 * A committed fixture app a live case composes over: the directory that
 * holds it, and its folder's name there. Each module's live tier owns its
 * own, such as the Database module's `live-app` and the Queue module's
 * `queue-live-app`.
 */
export type LiveAppBase = {
    readonly fixturesRootPath: string;
    readonly fixtureName: string;

    /**
     * Files every composition of the base adds, ahead of the generated
     * database config and a case's own overrides: a file the app needs
     * at its root that the committed tree cannot hold, such as its
     * `package.json`.
     */
    readonly filesEveryCompositionAdds?: FixtureOverrides;
};

/**
 * The live tier's whole application: a committed fixture app (the
 * Database module's `live-app` unless a case names another base)
 * composed into a temp root, with a `config/database.ts` generated from
 * the configuration a case builds out of the harness's coordinates,
 * then booted in-process and, when the case needs a socket, served on
 * the fixture's ephemeral port.
 *
 *     const composedRoot = await LiveApp.compose({
 *         default: "primary",
 *         bootCheck: "off",
 *         connections: { primary: harness.connectionConfigEntry({ applicationName: "voltis-live-…" }) },
 *     });
 *
 *     const application = await LiveApp.serve(composedRoot);
 *
 * A composed root is also what a spawned process boots from, from its
 * source or, once `buildMinified()` has built it with `voltis build
 * --minify` as a deploy does, from the bundle at {@link BUNDLE_ENTRY}:
 * any module's live tier can run its fixture minified this way. Every
 * application booted through here is tracked, and `installTeardown()`
 * settles each one's shutdown after every case, so no pool, socket or
 * signal listener outlives the case that opened it, then removes every
 * composed root and resets the framework's globals. A shutdown that
 * fails is never swallowed: the others still settle, and the failures
 * are rethrown together.
 */
export class LiveApp
{
    public static readonly displayName: string = "LiveApp";

    /** The Database module's `live-app`, the base `compose()` uses. */
    public static readonly DATABASE_BASE: LiveAppBase = {
        fixturesRootPath: fileURLToPath(new URL("../../../Database/tests/fixtures", import.meta.url)),
        fixtureName: "live-app",
    };

    /** The bundle `voltis build` writes, as a path from the app's root: the entry a built app is run from. */
    public static readonly BUNDLE_ENTRY: string = "dist/main.compiled.js";

    /** Where `voltis build --compile` writes the app's single executable, as a path from the app's root. */
    public static readonly EXECUTABLE_PATH: string = "dist/app";

    /** How long `buildMinified()` lets the build run when a case names no limit. */
    private static readonly DEFAULT_BUILD_TIMEOUT_MS: number = 30_000;

    /** The framework package, which `buildMinified()` links into a composed root as `node_modules/voltis`. */
    private static readonly FRAMEWORK_PACKAGE_PATH: string = fileURLToPath(new URL("../../../../../", import.meta.url));

    /** One composer per directory of fixtures, made the first time a base there is composed. */
    private static readonly composersByFixturesRoot = new Map<string, FixtureComposer>();

    private static readonly applicationsAwaitingTeardown = new Set<Application>();

    /**
     * Composes `live-app` with its `config/database.ts` generated from
     * `databaseConfig`, then the scenario's own overrides. `null` keeps
     * the base fixture's file: the no-database state, with `default:
     * null`, no entries and the boot check off.
     */
    public static compose(databaseConfig: DatabaseConfigShape | null, overrides: FixtureOverrides = {}): Promise<string>
    {
        return LiveApp.composeFrom(LiveApp.DATABASE_BASE, databaseConfig, overrides);
    }

    /**
     * Composes `base` as `compose()` composes `live-app`: the files the
     * base says every composition adds, its `config/database.ts`
     * generated from `databaseConfig`, or kept for `null`, then the
     * scenario's own overrides.
     */
    public static composeFrom(
        base: LiveAppBase,
        databaseConfig: DatabaseConfigShape | null,
        overrides: FixtureOverrides = {}
    ): Promise<string>
    {
        return LiveApp.composerFor(base).compose(base.fixtureName, {
            ...base.filesEveryCompositionAdds,
            ...(databaseConfig === null
                ? {}
                : { "config/database.ts": { inlineSource: LiveApp.databaseConfigSource(base, databaseConfig) } }),
            ...overrides,
        });
    }

    /** Absolute path of a committed override file: `<base>/overrides/<relativePath>`, `live-app`'s by default. */
    public static overridePath(relativePath: string, base: LiveAppBase = LiveApp.DATABASE_BASE): string
    {
        return joinPath(base.fixturesRootPath, base.fixtureName, "overrides", relativePath);
    }

    /**
     * Overrides that copy each committed file under the base's
     * `overrides/` (`live-app`'s by default) to the same path in the
     * composed app — how a module committed there, tree and all, is
     * composed in.
     */
    public static overridesAtTheirPaths(relativePaths: readonly string[], base: LiveAppBase = LiveApp.DATABASE_BASE): FixtureOverrides
    {
        return Object.fromEntries(relativePaths.map((relativePath) => [
            relativePath,
            { copyFrom: LiveApp.overridePath(relativePath, base) },
        ]));
    }

    /**
     * Boots an application over a composed root, in this process. It is
     * tracked before it boots, so one whose boot fails midway is still
     * shut down. The first phase of the logger's bootstrap writes to the
     * console alone, so it is silenced: the fixture's own logging config
     * takes over once the configuration loads.
     */
    public static async boot(composedRoot: string): Promise<Application>
    {
        const application = new Application({ basePath: composedRoot });

        LiveApp.applicationsAwaitingTeardown.add(application);
        getGlobalLogger().setLevel(LogLevel.SILENT);
        await application.boot();

        return application;
    }

    /**
     * Boots an application over a composed root and binds its server,
     * at `application.serverUrl`.
     */
    public static async serve(composedRoot: string): Promise<Application>
    {
        const application = await LiveApp.boot(composedRoot);

        application.run();

        return application;
    }

    /**
     * Builds the app at `composedRoot` with `voltis build --minify`, as a
     * deploy builds one, and fails, showing what the build wrote, when it
     * exits with another code than 0 or leaves no bundle at
     * {@link BUNDLE_ENTRY}. A composed root has no `node_modules` of its
     * own, where a deploy's `bun install` would put the framework, so the
     * framework package is linked in as `node_modules/voltis` first. A
     * case then runs the bundle through `SubprocessApp` with
     * `entry: LiveApp.BUNDLE_ENTRY`.
     */
    public static async buildMinified(composedRoot: string, buildTimeoutMs: number = LiveApp.DEFAULT_BUILD_TIMEOUT_MS): Promise<void>
    {
        await LiveApp.runVoltisBuild(composedRoot, ["build", "--minify"], LiveApp.BUNDLE_ENTRY, buildTimeoutMs);
    }

    /**
     * Builds the app at `composedRoot` with `voltis build --minify
     * --compile`, into the single executable at {@link EXECUTABLE_PATH},
     * and fails as {@link buildMinified} does. A case then runs it
     * through `SubprocessApp` with `executable: LiveApp.EXECUTABLE_PATH`.
     */
    public static async buildExecutable(composedRoot: string, buildTimeoutMs: number = LiveApp.DEFAULT_BUILD_TIMEOUT_MS): Promise<void>
    {
        await LiveApp.runVoltisBuild(composedRoot, ["build", "--minify", "--compile"], LiveApp.EXECUTABLE_PATH, buildTimeoutMs);
    }

    /**
     * Runs one `voltis build` of the app at `composedRoot` and fails,
     * showing what the build wrote, when it exits with another code than
     * 0 or leaves nothing at `builtFilePath`.
     */
    private static async runVoltisBuild(
        composedRoot: string,
        buildArguments: readonly string[],
        builtFilePath: string,
        buildTimeoutMs: number
    ): Promise<void>
    {
        mkdirSync(joinPath(composedRoot, "node_modules"), { recursive: true });
        symlinkSync(LiveApp.FRAMEWORK_PACKAGE_PATH, joinPath(composedRoot, "node_modules", "voltis"));

        const build = await SubprocessApp.runToExit(composedRoot, { arguments: buildArguments, exitTimeoutMs: buildTimeoutMs });

        build.expectExitCode(0);

        if (existsSync(joinPath(composedRoot, builtFilePath)) === false)
        {
            throw new Error(
                `The build of ${composedRoot} exited with code 0 but wrote no ${builtFilePath}.\n` +
                `--- stdout ---\n${build.standardOutput}\n--- stderr ---\n${build.standardError}`
            );
        }
    }

    /**
     * A JSON request to a served application, answered as its status and
     * the JSON it sent back.
     */
    public static async sendJson<BodyType>(
        application: Application,
        method: string,
        path: string,
        payload: Readonly<Record<string, unknown>> | null = null
    ): Promise<{ readonly status: number; readonly body: BodyType }>
    {
        const response = await fetch(new URL(path, application.serverUrl), {
            method: method,
            headers: { "Accept": "application/json", "Content-Type": "application/json" },
            ...(payload === null ? {} : { body: JSON.stringify(payload) }),
        });

        return { status: response.status, body: await response.json() as BodyType };
    }

    /**
     * Puts the booted logger on a capturing transport, at debug level,
     * so a case can read what the application logged.
     */
    public static captureLogger(): CapturingTransport
    {
        const capturingTransport = new CapturingTransport();

        getGlobalLogger().setTransports([capturingTransport]);
        getGlobalLogger().setLevel(LogLevel.DEBUG);

        return capturingTransport;
    }

    /**
     * Shuts down every application booted since the last call. Each one
     * settles whatever another's shutdown does, and the failures are
     * rethrown together once all have settled.
     */
    public static async shutdownAll(): Promise<void>
    {
        const applications = [...LiveApp.applicationsAwaitingTeardown];

        LiveApp.applicationsAwaitingTeardown.clear();

        const outcomes = await Promise.allSettled(applications.map((application) => application.shutdown()));
        const failures = outcomes
            .filter((outcome): outcome is PromiseRejectedResult => outcome.status === "rejected")
            .map((outcome) => outcome.reason);

        if (failures.length > 0)
        {
            throw new AggregateError(
                failures,
                `LiveApp.shutdownAll: ${failures.length} of ${applications.length} application(s) failed to shut down cleanly.`
            );
        }
    }

    /**
     * Registers the per-case teardown in the enclosing `describe`: the
     * framework's globals reset before each case, and after it, in this
     * order, every booted application shut down, every composed root
     * removed, and the globals reset again. Bun runs `afterEach` hooks in
     * the order they were registered, so a suite whose spawned processes
     * serve from composed roots registers their teardown first.
     */
    public static installTeardown(): void
    {
        beforeEach(() => {
            resetFrameworkGlobals();
        });

        afterEach(async () => {
            await LiveApp.shutdownAll();
        });

        afterEach(async () => {
            await FixtureComposer.removeAll();
        });

        afterEach(() => {
            resetFrameworkGlobals();
        });
    }

    private static composerFor(base: LiveAppBase): FixtureComposer
    {
        const existingComposer = LiveApp.composersByFixturesRoot.get(base.fixturesRootPath);

        if (existingComposer !== undefined)
        {
            return existingComposer;
        }

        const composer = new FixtureComposer({
            fixturesRootPath: base.fixturesRootPath,
            temporaryDirectoryPrefix: `voltis-${base.fixtureName}-`,
        });

        LiveApp.composersByFixturesRoot.set(base.fixturesRootPath, composer);

        return composer;
    }

    private static databaseConfigSource(base: LiveAppBase, databaseConfig: DatabaseConfigShape): string
    {
        return `// Composed over \`${base.fixtureName}\` as \`config/database.ts\` (generated from the live harness coordinates).\n`
            + "import type { DatabaseConfigShape } from \"#voltis/modules/Database/Config/DatabaseConfig\";\n\n"
            + `export const databaseConfig: DatabaseConfigShape = ${JSON.stringify(databaseConfig, null, 4)};\n`;
    }
}
