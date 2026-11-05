import { afterEach, beforeEach } from "bun:test";
import { join as joinPath } from "node:path";
import { fileURLToPath } from "node:url";

import { getGlobalLogger } from "@voltis/modules/Logging/GlobalLoggerAccessor";
import { LogLevel } from "@voltis/modules/Logging/LogLevel";
import { Application } from "@voltis/modules/System/Application";
import { FixtureComposer } from "@voltis/modules/Testing/Internal/Fixtures/FixtureComposer";
import { CapturingTransport } from "@voltis/modules/Testing/Internal/Logging/LoggingTestHelpers";
import { resetFrameworkGlobals } from "@voltis/modules/Testing/Internal/System/FrameworkGlobalsReset";
import type { DatabaseConfigShape } from "@voltis/modules/Database/Config/DatabaseConfig";
import type { FixtureOverrides } from "@voltis/modules/Testing/Internal/Fixtures/FixtureComposer";

/**
 * The live tier's whole application: the Database module's `live-app`
 * fixture composed into a temp root, with a `config/database.ts`
 * generated from the configuration a case builds out of the harness's
 * coordinates, then booted in-process and, when the case needs a
 * socket, served on the fixture's ephemeral port.
 *
 *     const composedRoot = await LiveApp.compose({
 *         default: "primary",
 *         bootCheck: "off",
 *         connections: { primary: harness.connectionConfigEntry({ applicationName: "voltis-live-…" }) },
 *     });
 *
 *     const application = await LiveApp.serve(composedRoot);
 *
 * A composed root is also what a spawned process boots from. Every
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

    private static readonly FIXTURES_ROOT_PATH: string = fileURLToPath(
        new URL("../../../Database/tests/fixtures", import.meta.url)
    );

    private static readonly BASE_FIXTURE_NAME: string = "live-app";

    private static readonly composer: FixtureComposer = new FixtureComposer({
        fixturesRootPath: LiveApp.FIXTURES_ROOT_PATH,
        temporaryDirectoryPrefix: "voltis-database-live-app-",
    });

    private static readonly applicationsAwaitingTeardown = new Set<Application>();

    /**
     * Composes `live-app` with its `config/database.ts` generated from
     * `databaseConfig`, then the scenario's own overrides. `null` keeps
     * the base fixture's file: the no-database state, with `default:
     * null`, no entries and the boot check off.
     */
    public static compose(databaseConfig: DatabaseConfigShape | null, overrides: FixtureOverrides = {}): Promise<string>
    {
        return LiveApp.composer.compose(LiveApp.BASE_FIXTURE_NAME, {
            ...(databaseConfig === null
                ? {}
                : { "config/database.ts": { inlineSource: LiveApp.databaseConfigSource(databaseConfig) } }),
            ...overrides,
        });
    }

    /** Absolute path of a committed override file: `live-app/overrides/<relativePath>`. */
    public static overridePath(relativePath: string): string
    {
        return joinPath(LiveApp.FIXTURES_ROOT_PATH, LiveApp.BASE_FIXTURE_NAME, "overrides", relativePath);
    }

    /**
     * Overrides that copy each committed file under `live-app/overrides/`
     * to the same path in the composed app — how a module committed
     * there, tree and all, is composed in.
     */
    public static overridesAtTheirPaths(relativePaths: readonly string[]): FixtureOverrides
    {
        return Object.fromEntries(relativePaths.map((relativePath) => [
            relativePath,
            { copyFrom: LiveApp.overridePath(relativePath) },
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

    private static databaseConfigSource(databaseConfig: DatabaseConfigShape): string
    {
        return "// Composed over `live-app` as `config/database.ts` (generated from the live harness coordinates).\n"
            + "import type { DatabaseConfigShape } from \"@voltis/modules/Database/Config/DatabaseConfig\";\n\n"
            + `export const databaseConfig: DatabaseConfigShape = ${JSON.stringify(databaseConfig, null, 4)};\n`;
    }
}
