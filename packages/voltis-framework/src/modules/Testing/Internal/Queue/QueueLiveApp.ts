import { existsSync, readFileSync } from "node:fs";
import { join as joinPath } from "node:path";
import { fileURLToPath } from "node:url";

import type { DatabaseConfigShape, DatabaseConnectionConfig } from "@voltis/modules/Database/Config/DatabaseConfig";
import type { DatabaseValue } from "@voltis/modules/Database/Types/DatabaseValue";
import { Duration } from "@voltis/modules/DateTime/Duration";
import { QueueValueDomain } from "@voltis/modules/Queue/Internal/QueueValueDomain";
import { LiveApp } from "@voltis/modules/Testing/Internal/Database/LiveApp";
import { SubprocessApp } from "@voltis/modules/Testing/Internal/Process/SubprocessApp";
import type { SubprocessExit } from "@voltis/modules/Testing/Internal/Process/SubprocessApp";
import { waitUntil } from "@voltis/modules/Testing/Internal/Database/LiveTestSupport";
import type { JobClass } from "@voltis/modules/Job/Types/JobClass";
import type { LiveAppBase } from "@voltis/modules/Testing/Internal/Database/LiveApp";
import type { LiveDatabaseHarness } from "@voltis/modules/Testing/Internal/Database/LiveDatabaseHarness";
import type { FixtureOverrides } from "@voltis/modules/Testing/Internal/Fixtures/FixtureComposer";

/** One line a probe job wrote, with the process that wrote it and when. */
export type ProbeNote = Readonly<Record<string, unknown>> & { readonly pid: number; readonly at: number };

/** One record a spawned process logged as a JSON line. */
export type WorkerLogLine = {
    readonly ts: string;
    readonly level: string;
    readonly channel: string;
    readonly message: string;
    readonly context: Readonly<Record<string, unknown>>;
};

/** What a spawned process wrote, as `SubprocessApp` and a finished run both hold it. */
export type ProcessOutput = {
    readonly standardOutput: string;
    readonly standardError: string;
};

/** The queue's tables that hold one row for each job, each row naming the job's queue. */
export type JobRowTable = "jobs" | "failed_jobs" | "finished_jobs";

/** Which of the application's rows `applicationRowCount()` counts. */
export type ApplicationRowsFilter = {
    /**
     * A condition the rows must also meet (`id = $1`, `job like $1`), its
     * values in {@link parameters}, from `$1`. Every row when left out.
     */
    readonly where?: string;

    readonly parameters?: readonly DatabaseValue[];
};

/** What `applicationRowsOf()` reads of each row, which rows, and in what order. */
export type ApplicationRowsQuery = ApplicationRowsFilter & {
    /** Each a column, or an expression with its alias (`payload #>> '{mail,props,note}' as note`). */
    readonly columns: readonly string[];

    /** The ORDER BY list (`failed_at, id`), so rows come back in the same order on every run. */
    readonly orderBy: string;
};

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
 * queue jobs, spawns workers from the same root, from its source or from
 * the bundle `LiveApp.buildMinified()` builds there, and reads back the rows of
 * the jobs it queued with `applicationRowsOf()`. A case about a transaction
 * the queue cannot join gives the app a second database connection with
 * `databaseConfigOverride()`. Job classes are
 * imported from the composed root (`jobClass()`), never from the committed
 * tree: the in-process boot scans the composed copy, and a class imported
 * from another path would be a different class to it.
 */
export class QueueLiveApp
{
    public static readonly displayName: string = "QueueLiveApp";

    private static readonly FIXTURES_ROOT_PATH: string = fileURLToPath(new URL("../../../Queue/tests/fixtures", import.meta.url));

    /**
     * The fixture, and the `package.json` every composition of it adds.
     * An app root holds a `package.json`, which the `queue:start` and
     * `server:*` commands look for, but the committed tree cannot: a
     * `package.json` there would make the fixture a package of its own,
     * and a file loaded from the tree where it sits would no longer
     * resolve the imports the framework's `package.json` declares for
     * the framework's own files. So it is committed as
     * `overrides/app-root-package.json` and composed in.
     */
    public static readonly BASE: LiveAppBase = {
        fixturesRootPath: QueueLiveApp.FIXTURES_ROOT_PATH,
        fixtureName: "queue-live-app",
        filesEveryCompositionAdds: {
            "package.json": {
                copyFrom: joinPath(QueueLiveApp.FIXTURES_ROOT_PATH, "queue-live-app", "overrides", "app-root-package.json"),
            },
        },
    };

    /** The database connection `compose()` makes the default, which the fixture's `database` queue connection writes through. */
    public static readonly QUEUE_DATABASE_CONNECTION: string = "primary";

    /**
     * The arguments of a worker that takes one of the application's jobs and
     * exits, for `startWorker()` and `runWorkerUntilItExits()`. A job on the
     * framework's own queue is not counted, so a worker running one is
     * stopped with `stopWorkerOnce()` instead.
     */
    public static readonly ONE_JOB_THEN_EXIT: readonly string[] = ["--max-jobs=1"];

    /** The line a worker logs once it is taking jobs, which `startWorker()` waits for. */
    public static readonly WORKER_READY_LINE: string = "The queue worker is taking jobs.";

    /**
     * The environment a spawned process of the fixture needs to log its
     * records as JSON lines to the console, those at warn and above on
     * stderr and the rest on stdout; without it the app logs nothing, as a
     * case's in-process boot does.
     */
    public static readonly CONSOLE_LOGGING: Readonly<Record<string, string>> = { PROBE_LOG_OUTPUT: "console" };

    /** How close to the turn of the hour a case may start before `waitUntilClearOfTheHourTurn()` waits the turn out. */
    public static readonly HOUR_TURN_MARGIN_MS: number = Duration.ofSeconds(20).toMilliseconds();

    /** The longest `waitUntilClearOfTheHourTurn()` waits, which a case's timeout makes room for. */
    public static readonly LONGEST_HOUR_TURN_WAIT_MS: number = QueueLiveApp.HOUR_TURN_MARGIN_MS + Duration.ofSeconds(1).toMilliseconds();

    /**
     * Composes the fixture with one database connection, `primary`, on the
     * harness's coordinates (its test file's schema first on the search path),
     * named `applicationName` in `pg_stat_activity`, then the case's own
     * overrides.
     */
    public static compose(
        harness: LiveDatabaseHarness,
        applicationName: string,
        overrides: FixtureOverrides = {}
    ): Promise<string>
    {
        return LiveApp.composeFrom(QueueLiveApp.BASE, QueueLiveApp.databaseConfigFor(harness, applicationName), overrides);
    }

    /**
     * The database config `compose()` gives an app: `primary`, the
     * default, which the `database` queue connection writes through, on
     * the harness's coordinates and named `applicationName` in
     * `pg_stat_activity`, and beside it a connection for each name in
     * `otherConnectionNames`, to the same database under the same
     * schema, named `<applicationName>-<connection name>`. A name
     * repeated, or `primary` among them, is refused, since its entry
     * would replace another one without a word.
     */
    public static databaseConfigFor(
        harness: LiveDatabaseHarness,
        applicationName: string,
        otherConnectionNames: readonly string[] = []
    ): DatabaseConfigShape
    {
        const connections: Record<string, DatabaseConnectionConfig> = {
            [QueueLiveApp.QUEUE_DATABASE_CONNECTION]: harness.connectionConfigEntry({ applicationName: applicationName }),
        };

        for (const connectionName of otherConnectionNames)
        {
            if (Object.hasOwn(connections, connectionName))
            {
                throw new Error(
                    `QueueLiveApp was asked for the database connection '${connectionName}' twice, or under the name of ` +
                    `the one the queue writes through, '${QueueLiveApp.QUEUE_DATABASE_CONNECTION}'.`
                );
            }

            connections[connectionName] = harness.connectionConfigEntry({ applicationName: `${applicationName}-${connectionName}` });
        }

        return { default: QueueLiveApp.QUEUE_DATABASE_CONNECTION, bootCheck: "off", connections: connections };
    }

    /**
     * An override of the composed app's `config/database.ts` holding
     * `databaseConfigFor()` with `otherConnectionNames`, for a case about
     * a transaction on a connection the queue cannot join. It is for an
     * app composed through a helper that takes a case's own overrides
     * after its own, such as `AuthLiveApp`, so the case names the same
     * `applicationName` it gave that helper.
     */
    public static databaseConfigOverride(
        harness: LiveDatabaseHarness,
        applicationName: string,
        otherConnectionNames: readonly string[]
    ): FixtureOverrides
    {
        const databaseConfig = QueueLiveApp.databaseConfigFor(harness, applicationName, otherConnectionNames);

        return {
            "config/database.ts": {
                // Generated from the harness's coordinates, which no committed file can hold.
                inlineSource: `// Composed over \`${QueueLiveApp.BASE.fixtureName}\` as \`config/database.ts\` (generated from the live harness coordinates).\n`
                    + "import type { DatabaseConfigShape } from \"@voltis/modules/Database/Config/DatabaseConfig\";\n\n"
                    + `export const databaseConfig: DatabaseConfigShape = ${JSON.stringify(databaseConfig, null, 4)};\n`,
            },
        };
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

    /**
     * Waits until `hasHappened` answers true, then stops `worker` as a
     * process manager does, with SIGTERM, and hands back how it exited. For
     * a case whose worker runs the framework's own jobs, which `--max-jobs`
     * does not count, so the worker cannot be told to exit after them: the
     * case names the outcome it waits for instead, such as the job's row in
     * the finished jobs table.
     */
    public static async stopWorkerOnce(
        worker: SubprocessApp,
        hasHappened: () => boolean | Promise<boolean>,
        description: string,
        ceilingMs: number = 15_000
    ): Promise<SubprocessExit>
    {
        await waitUntil(hasHappened, description, ceilingMs);
        worker.signal("SIGTERM");

        return await worker.waitForExit();
    }

    /**
     * Starts a worker as `startWorker()` does, with arguments that make it
     * stop by itself, such as `--max-jobs=1`, and waits for it to exit.
     * Fails, showing what it wrote to its standard error, when it exits
     * any other way than with code 0. Hands the exited worker back, whose
     * pid and output a case reads.
     */
    public static async runWorkerUntilItExits(composedRoot: string, workerArguments: readonly string[]): Promise<SubprocessApp>
    {
        const worker = await QueueLiveApp.startWorker(composedRoot, workerArguments);
        const exit = await worker.waitForExit();

        if (exit.exitCode !== 0)
        {
            throw new Error(
                `The worker (pid ${worker.pid}) started with ${JSON.stringify(workerArguments)} exited with code ` +
                `${String(exit.exitCode)} and signal ${String(exit.signalCode)}.\n--- stderr ---\n${worker.standardError}`
            );
        }

        return worker;
    }

    /**
     * Waits out the turn of the hour when it is close, for a case about the
     * framework's own jobs. Every worker serves the framework's own queue,
     * where the hourly prunes (of finished jobs, of the mail history when it
     * is on, and of auth's links and codes) are queued at the turn on the
     * wall clock, so a case about one of them whose workers ran across the
     * turn would find another run beside the one it is about. A case about
     * the application's jobs needs no wait: it reads the application's rows
     * alone (`applicationRowsOf()`, `applicationRowCount()`), and
     * `--max-jobs` counts no job on the framework's queue. A case that
     * starts less than {@link HOUR_TURN_MARGIN_MS} before the turn waits
     * until a second past it; any other case does not wait.
     */
    public static async waitUntilClearOfTheHourTurn(): Promise<void>
    {
        const waitMs = QueueLiveApp.millisecondsToWaitForTheHourTurn(Date.now());

        if (waitMs > 0)
        {
            await Bun.sleep(waitMs);
        }
    }

    /**
     * How long `waitUntilClearOfTheHourTurn()` waits when called at
     * `epochMilliseconds`: until a second past the turn of the hour when
     * the turn is less than {@link HOUR_TURN_MARGIN_MS} away, and 0
     * otherwise.
     */
    public static millisecondsToWaitForTheHourTurn(epochMilliseconds: number): number
    {
        const millisecondsPerHour = Duration.ofHours(1).toMilliseconds();
        const millisecondsToTheTurn = millisecondsPerHour - (epochMilliseconds % millisecondsPerHour);

        if (millisecondsToTheTurn < QueueLiveApp.HOUR_TURN_MARGIN_MS)
        {
            return millisecondsToTheTurn + Duration.ofSeconds(1).toMilliseconds();
        }

        return 0;
    }

    /**
     * Every record a spawned process has logged as a JSON line so far: its
     * standard output's, then its standard error's, since the console
     * transport writes warnings and errors to the second. Only complete
     * lines are read, so a line still being written is left for a later
     * read rather than failing to parse, and a line that is not a log
     * record (a JSON note, a stray object) is passed over.
     */
    public static logLinesOf(output: ProcessOutput): readonly WorkerLogLine[]
    {
        return [output.standardOutput, output.standardError]
            .flatMap((text) => text.split("\n").slice(0, -1))
            .filter((line) => line.startsWith("{"))
            .map((line) => JSON.parse(line) as Partial<WorkerLogLine>)
            .filter((record): record is WorkerLogLine =>
                typeof record.channel === "string" && typeof record.message === "string"
            );
    }

    /** The id a spawned worker reserves jobs under, read from the line it logs once it is taking jobs. */
    public static workerIdOf(worker: ProcessOutput & { readonly pid: number }): string
    {
        const readyLine = QueueLiveApp.logLinesOf(worker)
            .find((line) => line.channel === "Queue" && line.message === QueueLiveApp.WORKER_READY_LINE);
        const workerId = readyLine?.context["worker"];

        if (typeof workerId !== "string")
        {
            throw new Error(`The worker (pid ${worker.pid}) logged no worker id with its ready line.`);
        }

        return workerId;
    }

    /**
     * The rows of `table`, in the harness's schema, of the jobs on the
     * application's own queues, read through the harness's admin
     * connection with the columns and the order `query` names. Rows on the
     * framework's own queue are left out: every worker serves it, and
     * takes the framework's hourly prunes there as they come due, so a
     * case that read every row could find one of the framework's jobs
     * beside its own.
     */
    public static async applicationRowsOf(
        harness: LiveDatabaseHarness,
        table: JobRowTable,
        query: ApplicationRowsQuery
    ): Promise<readonly Readonly<Record<string, unknown>>[]>
    {
        const result = await harness.adminExecute(
            `select ${query.columns.join(", ")} from ${QueueLiveApp.applicationRowsFrom(harness, table)} as application_rows` +
            `${QueueLiveApp.whereClauseOf(query)} order by ${query.orderBy}`,
            query.parameters ?? []
        );

        return result.rows;
    }

    /**
     * How many of the application's rows `table` holds, in the harness's
     * schema, of those that meet `filter`'s condition: every one when it
     * names none. Rows on the framework's own queue are left out, as
     * `applicationRowsOf()` leaves them out.
     */
    public static async applicationRowCount(
        harness: LiveDatabaseHarness,
        table: JobRowTable,
        filter: ApplicationRowsFilter = {}
    ): Promise<number>
    {
        const result = await harness.adminExecute(
            `select count(*)::int as row_count from ${QueueLiveApp.applicationRowsFrom(harness, table)} as application_rows` +
            QueueLiveApp.whereClauseOf(filter),
            filter.parameters ?? []
        );

        return (result.rows[0] as { readonly row_count: number }).row_count;
    }

    /**
     * The rows of `table`, in the harness's schema, on the application's
     * own queues, as the source of a FROM clause a case writes itself
     * (`select id from ${applicationRowsFrom(harness, "jobs")} as job`).
     * Rows on the framework's own queue are left out, as
     * `applicationRowsOf()` leaves them out. The framework's queue name is
     * written into the text, a constant of the framework's own, so the
     * case's statement keeps its parameters from `$1`.
     */
    public static applicationRowsFrom(harness: LiveDatabaseHarness, table: JobRowTable): string
    {
        return `(select * from ${harness.qualifiedName(table)} where queue <> '${QueueValueDomain.INTERNAL_QUEUE_NAME}')`;
    }

    /**
     * `table`'s name in the harness's schema, every row of it, the
     * framework's own included: for a statement that changes rows, locks
     * them or adds a trigger, and for a case about the framework's own
     * jobs, which reads them on purpose. A case reading the application's
     * jobs reads them through `applicationRowsOf()`,
     * `applicationRowCount()` or `applicationRowsFrom()` instead, which
     * `QueueTableReadsInLiveTests` holds every live test to.
     */
    public static wholeTableOf(harness: LiveDatabaseHarness, table: JobRowTable): string
    {
        return harness.qualifiedName(table);
    }

    /** The WHERE clause of `filter`'s condition, or nothing when it names none. */
    private static whereClauseOf(filter: ApplicationRowsFilter): string
    {
        return filter.where === undefined ? "" : ` where ${filter.where}`;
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
