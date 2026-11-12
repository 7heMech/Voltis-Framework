import { existsSync, readFileSync } from "node:fs";
import { join as joinPath } from "node:path";
import { fileURLToPath } from "node:url";

import { LiveApp } from "@voltis/modules/Testing/Internal/Database/LiveApp";
import { SubprocessApp } from "@voltis/modules/Testing/Internal/Process/SubprocessApp";
import type { JobClass } from "@voltis/modules/Job/Types/JobClass";
import type { LiveAppBase } from "@voltis/modules/Testing/Internal/Database/LiveApp";
import type { LiveDatabaseHarness } from "@voltis/modules/Testing/Internal/Database/LiveDatabaseHarness";
import type { FixtureOverrides } from "@voltis/modules/Testing/Internal/Fixtures/FixtureComposer";

/** One line a probe job wrote, with the process that wrote it and when. */
export type ProbeNote = Readonly<Record<string, unknown>> & { readonly pid: number; readonly at: number };

/**
 * The queue's live fixture, `Queue/tests/fixtures/queue-live-app`: an app
 * whose `database` queue connection runs on the database connection a case
 * composes in from its harness, with short leases and polls, and a Probe
 * module of jobs that block, sleep, fail, run once, hold a slow `failed()`
 * hook or leave code running. Each job notes what it did as a JSON line in
 * the file its payload names, so a case reads every attempt's story from
 * whichever worker process ran it.
 *
 * A case composes a root, boots it in-process through `LiveApp.boot()` to
 * queue jobs, and spawns workers from the same root. Job classes are
 * imported from the composed root (`jobClass()`), never from the committed
 * tree: the in-process boot scans the composed copy, and a class imported
 * from another path would be a different class to it.
 */
export class QueueLiveApp
{
    public static readonly displayName: string = "QueueLiveApp";

    public static readonly BASE: LiveAppBase = {
        fixturesRootPath: fileURLToPath(new URL("../../../Queue/tests/fixtures", import.meta.url)),
        fixtureName: "queue-live-app",
    };

    /** The line a worker logs once it is taking jobs, which `startWorker()` waits for. */
    public static readonly WORKER_READY_LINE: string = "The queue worker is taking jobs.";

    /**
     * The environment a spawned process of the fixture needs to log its
     * records as JSON lines to the console, those at warn and above on
     * stderr and the rest on stdout; without it the app logs nothing, as a
     * case's in-process boot does.
     */
    public static readonly CONSOLE_LOGGING: Readonly<Record<string, string>> = { PROBE_LOG_OUTPUT: "console" };

    /**
     * Composes the fixture with one database connection, `primary`, on the
     * harness's coordinates (its file's schema first on the search path),
     * named `applicationName` in `pg_stat_activity`, then the case's own
     * overrides.
     */
    public static compose(
        harness: LiveDatabaseHarness,
        applicationName: string,
        overrides: FixtureOverrides = {}
    ): Promise<string>
    {
        return LiveApp.composeFrom(QueueLiveApp.BASE, {
            default: "primary",
            bootCheck: "off",
            connections: { primary: harness.connectionConfigEntry({ applicationName: applicationName }) },
        }, overrides);
    }

    /** The probe job class `jobName`, as the app composed at `composedRoot` loads it. */
    public static async jobClass(composedRoot: string, jobName: string): Promise<JobClass>
    {
        const jobPath = joinPath(composedRoot, "modules/Probe/Application/Jobs", `${jobName}.ts`);

        if (existsSync(jobPath) === false)
        {
            throw new Error(`The queue's live fixture has no probe job '${jobName}'.`);
        }

        const jobModule = await import(jobPath) as Readonly<Record<string, unknown>>;
        const jobClass = jobModule[jobName];

        if (typeof jobClass !== "function")
        {
            throw new Error(`The queue's live fixture's ${jobName}.ts exports no class '${jobName}'.`);
        }

        return jobClass as JobClass;
    }

    /**
     * Spawns `queue:work --connection=database` from `composedRoot`, with
     * the arguments given after it and its logs on the console (warn and
     * above on stderr, the rest on stdout), and resolves once the worker is
     * taking jobs. `SubprocessApp.installTeardown()` kills it
     * after the case.
     */
    public static startWorker(composedRoot: string, workerArguments: readonly string[] = []): Promise<SubprocessApp>
    {
        return SubprocessApp.start(composedRoot, {
            arguments: ["queue:work", "--connection=database", ...workerArguments],
            env: QueueLiveApp.CONSOLE_LOGGING,
            readiness: { kind: "output", fragment: QueueLiveApp.WORKER_READY_LINE },
        });
    }

    /** Every note the probe jobs wrote to `noteFile`, oldest first; none before the first. */
    public static notesIn(noteFile: string): readonly ProbeNote[]
    {
        if (existsSync(noteFile) === false)
        {
            return [];
        }

        return readFileSync(noteFile, "utf-8")
            .split("\n")
            .filter((line) => line.length > 0)
            .map((line) => JSON.parse(line) as ProbeNote);
    }
}
