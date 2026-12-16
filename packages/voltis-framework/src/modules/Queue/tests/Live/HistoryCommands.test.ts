import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { fileURLToPath } from "node:url";

import type { DatabaseValue } from "#voltis/modules/Database/Types/DatabaseValue";
import { Clock } from "#voltis/modules/DateTime/Clock";
import { Duration } from "#voltis/modules/DateTime/Duration";
import { FrozenClock } from "#voltis/modules/DateTime/FrozenClock";
import type { Instant } from "#voltis/modules/DateTime/Instant";
import { resetBoundClock } from "#voltis/modules/DateTime/Internal/GlobalClockAccessor";
import type { WorkableQueueDriver } from "#voltis/modules/Queue/Drivers/QueueDriver";
import { JobFailureKind } from "#voltis/modules/Queue/Enums/JobFailureKind";
import { QueueManager } from "#voltis/modules/Queue/QueueManager";
import type { ScheduleEntry } from "#voltis/modules/Queue/Scheduling/Types/ScheduleEntry";
import type { JobLease } from "#voltis/modules/Queue/Types/JobLease";
import type { QueuedJobEnvelope } from "#voltis/modules/Queue/Types/QueuedJobEnvelope";
import { LiveApp } from "#voltis/modules/Testing/Internal/Database/LiveApp";
import type { LiveAppBase } from "#voltis/modules/Testing/Internal/Database/LiveApp";
import { liveDatabaseTestsEnabled } from "#voltis/modules/Testing/Internal/Database/LiveDatabaseGate";
import { LiveDatabaseHarness } from "#voltis/modules/Testing/Internal/Database/LiveDatabaseHarness";
import type { FixtureOverrides } from "#voltis/modules/Testing/Internal/Fixtures/FixtureComposer";
import { SubprocessApp } from "#voltis/modules/Testing/Internal/Process/SubprocessApp";
import type { SubprocessRun } from "#voltis/modules/Testing/Internal/Process/SubprocessRun";
import { QueueLiveApp } from "#voltis/modules/Testing/Internal/Queue/QueueLiveApp";
import { TestJobEnvelopes } from "#voltis/modules/Testing/Internal/Queue/TestJobEnvelopes";
import type { TestJobEnvelopeOverrides } from "#voltis/modules/Testing/Internal/Queue/TestJobEnvelopes";

/**
 * The queue's history commands as an operator runs them: `queue:failed`,
 * `queue:retry`, `queue:stats` and `queue:install-tables`, each a real
 * process of the queue's live fixture, against Postgres. What is pinned
 * here is what only the command shows: its options, the lines it writes
 * and on which stream, its exit code, the check of the tables it makes
 * before it reads, and that every value it echoes from a row reaches the
 * terminal with its control characters removed. What `DatabaseJobHistory`
 * reads and changes is pinned by `JobHistory.test.ts`, and what the
 * installer creates by `QueueTables.test.ts`.
 *
 * Each case composes `queue-live-app` with this file's overrides
 * (`fixtures/history-commands/overrides/`): a second database queue
 * connection, `reports`, in tables of its own, and for the schedule
 * cases a `Hist` module scheduling a job on `database` and one on the
 * sync connection. The case boots the same composed app in this process,
 * to put rows in place through the database driver as a worker would, and
 * then runs the commands from it.
 *
 * The commands read the real clock, so a time a row holds is set relative
 * to the case's start, by freezing this process's clock while the driver
 * writes it. A span a command shows is matched only in the units a few
 * seconds of start-up cannot change: `2h 0m` exactly, but `5m` with any
 * number of seconds.
 *
 * Runs only under the open gate (`bun run test:queue:live`); under
 * `test:all` every case skips and the hooks return before any socket.
 */

/** An application booted in this process over a composed root, for putting rows in place. */
type BootedApp = {
    readonly composedRoot: string;
    readonly queues: QueueManager;
    readonly driver: WorkableQueueDriver;
};

/** One box-drawn table a command wrote: its header row and its body rows, each cell trimmed. */
type RenderedTable = {
    readonly headers: readonly string[];
    readonly rows: readonly (readonly string[])[];
};

/** How a case composes the fixture. */
type CompositionOptions = {
    /** Whether the database connection's four tables are created before the case runs a command. */
    readonly installTables: boolean;

    /** The `config/queue.ts` variant under this file's overrides; the one keeping finished jobs by default. */
    readonly queueConfigFile?: string;

    /** Whether the `Hist` module and its scheduled job are composed in. */
    readonly withScheduleModule?: boolean;
};

/** What a case fails a job with. */
type FailureDetails = {
    readonly kind: JobFailureKind;
    readonly errorClass?: string;
    readonly errorMessage?: string;
};

/** The name the composed app's pool connects as, in `pg_stat_activity`. */
const APPLICATION_NAME: string = "voltis-live-history-commands";

/** The committed override files this file composes over `queue-live-app`. */
const OVERRIDES: LiveAppBase = {
    fixturesRootPath: fileURLToPath(new URL("../fixtures", import.meta.url)),
    fixtureName: "history-commands",
};

/** The files that compose the `Hist` module in. */
const SCHEDULE_MODULE_FILES: readonly string[] = [
    "modules/Hist/HistModule.ts",
    "modules/Hist/Application/Jobs/HistDigestJob.ts",
];

/** The worker id the rows a case holds through the driver are reserved under, unless it names another. */
const WORKER_ID: string = "voltis-live-history-worker";

/** How long a whole case may take: several commands boot one after another. */
const CASE_TIMEOUT_MS: number = 60_000;

/** How long one command may take to exit. */
const COMMAND_EXIT_TIMEOUT_MS: number = 30_000;

/**
 * The name a command shows for the class key of the jobs the driver is
 * handed, which is also the name `queue:retry --job` takes for it: the
 * class's module and its class name.
 */
const CONTRACT_QUALIFIED_NAME: string = "Contract:ContractJob";

/** The key the framework's prune job is registered under, its class name, and how a command shows it. */
const PRUNE_JOB_KEY: string = "voltis#PruneFinishedJobsJob";
const PRUNE_JOB_NAME: string = "PruneFinishedJobsJob";
const PRUNE_JOB_SHOWN: string = "voltis:PruneFinishedJobsJob (framework)";

/** The class name of the job the `Hist` module schedules, and how a command shows it. */
const DIGEST_JOB_NAME: string = "HistDigestJob";
const DIGEST_JOB_SHOWN: string = "Hist:HistDigestJob";

/** The queue the framework keeps for its own jobs. */
const FRAMEWORK_QUEUE: string = "voltis";

/** How a command refuses a sync connection, naming the connections that keep a history. */
const SYNC_REFUSAL: string =
    "QueueDriverNotWorkableError: Queue connection 'sync' runs its jobs inside the process that queues them, " +
    "so it has no worker, tables or job history. Use one of: database, reports, by setting QUEUE_CONNECTION " +
    "or passing --connection.";

/** The database connection's four tables, in the order a command names them. */
const DATABASE_TABLES: string = "jobs, failed_jobs, finished_jobs, job_schedules";

/** The `reports` connection's four tables, under the names this file's `config/queue.ts` gives them. */
const REPORTS_TABLES: string =
    "hist_reports_jobs, hist_reports_failed_jobs, hist_reports_finished_jobs, hist_reports_job_schedules";

/**
 * Every control character `ConsoleIo.sanitise()` removes but the newline
 * that ends each written line: what must never reach the terminal from a
 * row, an argument or a stored error.
 */
const CONTROL_CHARACTER_PATTERN: RegExp = /[\u0000-\u0009\u000B-\u001F\u007F-\u009F]/u;

/** One character outside the Basic Multilingual Plane, which takes two UTF-16 code units. */
const EMOJI: string = "\u{1F642}";

/** A high surrogate with no low surrogate after it, which no UTF-8 text can hold. */
const LONE_SURROGATE: string = "\uD800";

/**
 * What a lone surrogate in a job's error is stored as: the queue makes
 * failure text storable before it writes it, since Postgres holds text as
 * UTF-8.
 */
const REPLACEMENT_CHARACTER: string = "�";

/** The note under `queue:failed`'s table when a listed job's outcome is unknown. */
const UNKNOWN_OUTCOME_NOTE: string =
    "An unknown outcome means the job's worker was lost after the job may have started, so it may have done " +
    "its work. Check before retrying one with queue:retry.";

/** The warning `queue:retry` gives for the `runOnce` jobs it left, after their count. */
const RUN_ONCE_WARNING_TAIL: string =
    "runOnce job(s) where they are: each may already have done its work, so retrying it could do that work " +
    "twice. Pass --force to retry them anyway; each still runs at most once from there.";

/** The key of a class with the same name in another module, which `--job` names `Parcels:ContractJob`. */
const OTHER_MODULE_JOB_KEY: string = "modules/Parcels/Application/Jobs/ContractJob.ts#ContractJob";

/** How `queue:retry` refuses a call that names its jobs in more than one way. */
const ONE_SELECTION_REFUSAL: string = "Pass only one of these: the ids of the jobs to retry, --job, or --all.";

/** The form `queue:retry` says `--job` takes, before it says what is wrong with the value given. */
const JOB_NAME_FORM: string = "--job takes a job's module and its class name, as in --job=Orders:SendOrderReceiptJob.";

/** The note `queue:stats` adds when pruning finished jobs has fallen behind. */
const FALLEN_BEHIND_NOTE: string =
    "The oldest finished job is well past that, so pruning is not keeping up: the framework's " +
    "PruneFinishedJobsJob has been failing (see queue:failed), or no worker has been running for this connection.";

/** The headlines of `queue:stats`' warnings, which `--quiet` keeps. */
const NO_WORKER_TAKING_JOBS_HEADLINE: string = "No worker is taking jobs on queue connection 'database'.";
const NO_WORKER_RUNNING_SCHEDULE_HEADLINE: string = "No worker is running the schedule on queue connection 'database'.";
const UNSERVABLE_ENTRIES_HEADLINE: string = "Scheduled jobs are declared on a queue connection no worker can serve.";

/** The line `queue:stats` writes for an entry no worker has queued a run of. */
const NEVER_RECORDED_PRUNE_LINE: string =
    `${PRUNE_JOB_SHOWN} (0 * * * *): no worker running this version of the application has queued a run of it.`;

/** `queue:stats`' table headers, which tell its tables apart. */
const QUEUE_TABLE_HEADERS: readonly string[] = ["Queue", "Ready", "Delayed", "Running", "Lapsed", "Oldest ready job waiting"];
const RUNNING_TABLE_HEADERS: readonly string[] = ["ID", "Job", "Queue", "Attempts", "Worker", "Running for"];
const LAPSED_TABLE_HEADERS: readonly string[] = ["ID", "Job", "Queue", "Attempts", "Last worker", "Held for"];
const SCHEDULE_TABLE_HEADERS: readonly string[] = ["Job", "Schedule", "Time zone", "Last run queued was due", "Next run"];

/** `queue:failed`'s table headers. */
const FAILED_TABLE_HEADERS: readonly string[] = ["ID", "Job", "Queue", "Attempts", "Outcome", "Failed at", "Error"];

/** The history commands that read a connection's tables, each with the arguments it is run with. */
const READING_COMMANDS: readonly (readonly [string, readonly string[]])[] = [
    ["queue:failed", ["queue:failed"]],
    ["queue:retry --all", ["queue:retry", "--all"]],
    ["queue:stats", ["queue:stats"]],
];

/** Every history command, `queue:install-tables` among them, which creates the tables rather than reading them. */
const EVERY_HISTORY_COMMAND: readonly (readonly [string, readonly string[]])[] = [
    ...READING_COMMANDS,
    ["queue:install-tables", ["queue:install-tables"]],
];

/** A next run as `queue:stats` shows it: the time, then how long until it. */
const NEXT_RUN_PATTERN: RegExp = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z \(in (?:\d+ms|\d+s|\d+m \d+s|\d+h \d+m)\)$/u;

const liveTest = test.skipIf(liveDatabaseTestsEnabled() === false);
const harness = new LiveDatabaseHarness({ fileTag: "queue_history_commands" });

function overrideFile(relativePath: string): { readonly copyFrom: string }
{
    return { copyFrom: LiveApp.overridePath(relativePath, OVERRIDES) };
}

/**
 * Composes the fixture with this file's queue connections and, when asked,
 * its schedule module, boots it in this process, and creates the database
 * connection's tables unless the case wants them absent.
 */
async function bootApp(options: CompositionOptions): Promise<BootedApp>
{
    const overrides: FixtureOverrides = {
        "config/queue.ts": overrideFile(`config/${options.queueConfigFile ?? "queue.ts"}`),
        ...(options.withScheduleModule === true ? LiveApp.overridesAtTheirPaths(SCHEDULE_MODULE_FILES, OVERRIDES) : {}),
    };
    const composedRoot = await LiveApp.composeFrom(QueueLiveApp.BASE, {
        default: "primary",
        bootCheck: "off",
        connections: { primary: harness.connectionConfigEntry({ applicationName: APPLICATION_NAME }) },
    }, overrides);
    const application = await LiveApp.boot(composedRoot);
    const queues = await application.container.resolve(QueueManager);

    if (options.installTables)
    {
        await (await queues.tableInstallerFor("database")).install();
    }

    return { composedRoot: composedRoot, queues: queues, driver: await queues.workableDriverFor("database") };
}

/** Runs one command of the composed app as a real process and waits for it to exit. */
async function runCommand(composedRoot: string, commandArguments: readonly string[]): Promise<SubprocessRun>
{
    return await SubprocessApp.runToExit(composedRoot, {
        arguments: commandArguments,
        exitTimeoutMs: COMMAND_EXIT_TIMEOUT_MS,
    });
}

/** Fails the case when either stream carries a control character other than the newline ending each line. */
function expectNoControlCharacters(run: SubprocessRun): void
{
    expect(run.standardOutput).not.toMatch(CONTROL_CHARACTER_PATTERN);
    expect(run.standardError).not.toMatch(CONTROL_CHARACTER_PATTERN);
}

/** A comma-separated list of table names, each named with the test file's schema, as `queue:install-tables` reports them. */
function inFileSchema(tableList: string): string
{
    return tableList.split(", ").map((tableName) => `${harness.schemaName}.${tableName}`).join(", ");
}

/** A stream's lines, each trimmed, without the empty ones the warnings are set off with. */
function nonEmptyLinesOf(text: string): readonly string[]
{
    return text.split("\n").map((line) => line.trim()).filter((line) => line.length > 0);
}

/** The cells of one `│ … │ … │` line, each trimmed of the padding the renderer adds. */
function cellsOf(line: string): readonly string[]
{
    return line.split("│").slice(1, -1).map((cell) => cell.trim());
}

/** Every box-drawn table in `text`, in the order it was written. */
function tablesIn(text: string): readonly RenderedTable[]
{
    const tables: RenderedTable[] = [];
    const lines = text.split("\n");

    for (let lineIndex = 0; lineIndex < lines.length; lineIndex += 1)
    {
        if (lines[lineIndex]?.startsWith("╭") !== true)
        {
            continue;
        }

        // The top border, the header row, then the line under the headers.
        const headers = cellsOf(lines[lineIndex + 1] ?? "");
        const rows: (readonly string[])[] = [];
        let rowIndex = lineIndex + 3;

        while (lines[rowIndex]?.startsWith("│") === true)
        {
            rows.push(cellsOf(lines[rowIndex] ?? ""));
            rowIndex += 1;
        }

        tables.push({ headers: headers, rows: rows });
        lineIndex = rowIndex;
    }

    return tables;
}

/** The one table in `text` with exactly `headers`; fails the case when there is none, or more than one. */
function tableWithHeaders(text: string, headers: readonly string[]): RenderedTable
{
    const matchingTables = tablesIn(text).filter((table) => Bun.deepEquals(table.headers, headers));

    if (matchingTables.length !== 1)
    {
        throw new Error(`Expected one table headed ${headers.join(" | ")}, found ${matchingTables.length} in:\n${text}`);
    }

    return matchingTables[0] as RenderedTable;
}

/** The body row of `table` whose first cell is `firstCell`; fails the case when there is none. */
function rowStartingWith(table: RenderedTable, firstCell: string): readonly string[]
{
    const row = table.rows.find((candidate) => candidate[0] === firstCell);

    if (row === undefined)
    {
        throw new Error(`No row of the table headed ${table.headers.join(" | ")} starts with '${firstCell}'.`);
    }

    return row;
}

/** Runs `write` with this process's framework clock frozen at `instant`, the time the driver then writes into a row. */
async function atInstant<ResultType>(instant: Instant, write: () => Promise<ResultType>): Promise<ResultType>
{
    Clock.bind(new FrozenClock(instant));

    try
    {
        return await write();
    }
    finally
    {
        resetBoundClock();
    }
}

/** An envelope available and created at `instant`, so a worker at that time could reserve it. */
function envelopeAt(instant: Instant, overrides: TestJobEnvelopeOverrides): QueuedJobEnvelope
{
    return TestJobEnvelopes.of({ availableAt: instant, createdAt: instant, ...overrides });
}

/** A `runOnce` job's envelope, as `runOnce` stores one, with one attempt. */
function runOnceEnvelopeAt(instant: Instant, sequence: number): QueuedJobEnvelope
{
    return envelopeAt(instant, { id: TestJobEnvelopes.idAt(sequence), runOnce: true, maxAttempts: 1 });
}

/**
 * Reserves the oldest ready job at `instant`, failing the case unless it is
 * `jobId`. A row whose fields are outside their domains is held all the
 * same, as a worker holds one in order to fail it.
 */
async function holdAt(
    driver: WorkableQueueDriver,
    jobId: string,
    instant: Instant,
    options: { readonly workerId?: string; readonly lease?: Duration } = {}
): Promise<JobLease>
{
    const result = await atInstant(instant, async () =>
    {
        return await driver.reserve({ kind: "every-queue" }, options.workerId ?? WORKER_ID, options.lease ?? Duration.ofMinutes(5));
    });
    const lease = result.outcome === "invalid" ? result.lease : TestJobEnvelopes.reservationOf(result).lease;

    if (lease.jobId !== jobId)
    {
        throw new Error(`The driver held job ${lease.jobId}, not job ${jobId}.`);
    }

    return lease;
}

/**
 * Takes `envelope` through a worker's path into the failed jobs table at
 * `instant`: pushed, held, its start claimed when it runs once and its
 * outcome is to be unknown, then failed.
 */
async function failThroughDriver(
    driver: WorkableQueueDriver,
    envelope: QueuedJobEnvelope,
    instant: Instant,
    failure: FailureDetails = { kind: JobFailureKind.Failed }
): Promise<void>
{
    await driver.push(envelope);

    const lease = await holdAt(driver, envelope.id, instant);

    await atInstant(instant, async () =>
    {
        if (envelope.runOnce && failure.kind === JobFailureKind.OutcomeUnknown)
        {
            expect(await driver.claimStart(lease)).toBe("claimed");
        }

        expect(await driver.fail(lease, {
            kind: failure.kind,
            errorClass: failure.errorClass ?? "ParcelLabelError",
            errorMessage: failure.errorMessage ?? "The parcel's label could not be printed.",
            errorStack: null,
            countAttempt: true,
        })).toBe("settled");
    });
}

/** Takes `envelope` through a worker's path into the finished jobs table at `instant`. */
async function finishThroughDriver(driver: WorkableQueueDriver, envelope: QueuedJobEnvelope, instant: Instant): Promise<void>
{
    await driver.push(envelope);

    const lease = await holdAt(driver, envelope.id, instant);

    expect(await atInstant(instant, async () => await driver.finish(lease, { durationMs: 5 }))).toBe("settled");
}

/** The one schedule entry on `database` for `jobName`; fails the case when there is not exactly one. */
function entryFor(app: BootedApp, jobName: string): ScheduleEntry
{
    const entries = app.queues.scheduleEntriesFor("database").filter((entry) => entry.work.classKey.endsWith(`#${jobName}`));

    if (entries.length !== 1)
    {
        throw new Error(`Expected one schedule entry for ${jobName} on 'database', found ${entries.length}.`);
    }

    return entries[0] as ScheduleEntry;
}

/** The most recent run of `entry` due at or before `instant`; fails the case when it has none. */
function latestRunOf(entry: ScheduleEntry, instant: Instant): Instant
{
    const latestRunDueAt = entry.occurrences.latestAtOrBefore(instant);

    if (latestRunDueAt === null)
    {
        throw new Error(`The schedule entry for ${entry.work.classKey} has no run due by ${instant.toIso()}.`);
    }

    return latestRunDueAt;
}

/** Records `entry`'s last queued run as due at `lastRunDueAt`, or at a time no date can hold. */
async function recordScheduledRun(entry: ScheduleEntry, lastRunDueAt: Instant | "infinity"): Promise<void>
{
    await harness.adminExecute(
        `insert into ${harness.schemaName}.job_schedules (task, job, last_run_due_at) values ($1, $2, $3::timestamptz)`,
        [entry.taskKey, entry.work.classKey, lastRunDueAt]
    );
}

/** Records the most recent run of `entry` due by now, as a worker running the schedule would have. */
async function recordUpToDate(entry: ScheduleEntry): Promise<void>
{
    await recordScheduledRun(entry, latestRunOf(entry, Clock.now()));
}

/** How many rows of the test file's schema's `tableName` meet `condition`, read on the harness's own connection. */
async function rowCountOf(tableName: string, condition: string = "true", parameters: readonly DatabaseValue[] = []): Promise<number>
{
    const result = await harness.adminExecute(
        `select count(*)::int as row_count from ${harness.schemaName}.${tableName} where ${condition}`,
        parameters
    );

    return (result.rows[0] as { readonly row_count: number }).row_count;
}

/** The tables in the test file's schema, by name. */
async function tablesInSchema(): Promise<readonly string[]>
{
    const result = await harness.adminExecute(
        "select table_name::text as table_name from information_schema.tables where table_schema = $1 order by table_name",
        [harness.schemaName]
    );

    return result.rows.map((row) => row["table_name"] as string);
}

/** Replaces the queue's `tableName` with a table of the application's own under the same name, holding one row. */
async function replaceWithApplicationTable(tableName: string): Promise<void>
{
    await harness.adminExecuteRaw(`
        drop table if exists ${harness.schemaName}.${tableName};
        create table ${harness.schemaName}.${tableName} (id bigint primary key, title text not null);
        insert into ${harness.schemaName}.${tableName} (id, title) values (1, 'the application''s own row');
    `);
}

/** The rows of the application's own table that `replaceWithApplicationTable()` made. */
async function applicationRowsOf(tableName: string): Promise<readonly Readonly<Record<string, unknown>>[]>
{
    return (await harness.adminExecute(`select id::int as id, title from ${harness.schemaName}.${tableName}`)).rows;
}

beforeAll(async () =>
{
    if (liveDatabaseTestsEnabled() === false)
    {
        return;
    }

    await harness.start();
});

afterAll(async () =>
{
    await harness.stop();
});

describe("HistoryCommands", () =>
{
    // Registered first, so a command still running from a composed root is
    // killed before LiveApp's teardown removes the root.
    SubprocessApp.installTeardown();
    LiveApp.installTeardown();

    beforeEach(async () =>
    {
        if (liveDatabaseTestsEnabled() === false)
        {
            return;
        }

        await harness.resetOwnSchemas();
    });

    describe("before it reads anything", () =>
    {
        liveTest.each(EVERY_HISTORY_COMMAND)("%s with no --connection works the default connection, so an app whose default is sync is refused, naming the connections that have tables", async (_commandLine, commandArguments) =>
        {
            const app = await bootApp({ installTables: true });
            const run = await runCommand(app.composedRoot, commandArguments);

            run.expectExitCode(1);
            expect(run.standardError).toContain(SYNC_REFUSAL);
            expect(run.standardOutput).toBe("");
        }, CASE_TIMEOUT_MS);

        // The name an operator typed is echoed back inside the error, which
        // the console renders keeping its line breaks, so the error writes
        // each character a queue name cannot hold as an escape: a line break
        // in the name cannot start a new line, and none reaches the terminal.
        liveTest.each(EVERY_HISTORY_COMMAND)("%s with an unknown --connection exits 1, naming it with its control characters and line breaks written as escapes, and the configured connections", async (_commandLine, commandArguments) =>
        {
            const app = await bootApp({ installTables: true });
            const run = await runCommand(app.composedRoot, [...commandArguments, "--connection=data\u001b[31mbase\u0007\nspoofed"]);

            run.expectExitCode(1);
            expect(run.standardError).toContain(
                "UnknownQueueConnectionError: No queue connection named 'data\\u{001B}[31mbase\\u{0007}\\u{000A}spoofed' " +
                "is configured. Configured connections: sync, database, reports."
            );
            expectNoControlCharacters(run);
        }, CASE_TIMEOUT_MS);

        // Without the check, the read would fail with the server's own
        // `relation "…" does not exist`, which names neither the connection
        // nor the command that creates the tables.
        liveTest.each(READING_COMMANDS)("%s with its tables missing exits 1, naming every missing table and queue:install-tables for its connection, never the server's own error", async (_commandLine, commandArguments) =>
        {
            const app = await bootApp({ installTables: false });
            const run = await runCommand(app.composedRoot, [...commandArguments, "--connection=database"]);

            run.expectExitCode(1);
            expect(run.standardError).toContain(
                `QueueTablesMissingError: Queue connection 'database' is missing one or more of its tables: ${DATABASE_TABLES}. ` +
                "Create them with 'queue:install-tables --connection=database', adding '--print' to see the SQL."
            );
            expect(run.standardError).not.toContain("does not exist");
            expect(run.standardOutput).toBe("");
        }, CASE_TIMEOUT_MS);

        liveTest.each(READING_COMMANDS)("%s with an application's own table under the failed jobs table's name exits 1, naming the table and the setting to change, and leaves the table as it was", async (_commandLine, commandArguments) =>
        {
            const app = await bootApp({ installTables: true });

            await replaceWithApplicationTable("failed_jobs");

            const run = await runCommand(app.composedRoot, [...commandArguments, "--connection=database"]);

            run.expectExitCode(1);
            expect(run.standardError).toContain(
                `QueueTableMismatchError: Queue connection 'database' cannot use '${harness.schemaName}.failed_jobs', which its ` +
                "table name 'failed_jobs' reaches on the search path: it is not in the shape queue connection 'database' " +
                "needs, since it lacks the columns"
            );
            expect(run.standardError).toContain("give queue connection 'database' another table with the setting queue.connections.database.tables.failed,");
            expect(await applicationRowsOf("failed_jobs")).toEqual([{ id: 1, title: "the application's own row" }]);
        }, CASE_TIMEOUT_MS);
    });

    describe("queue:failed", () =>
    {
        liveTest("lists each failed job newest first: its id, its job's module and class name rather than its class key, its queue, attempts, outcome, when it failed and its error", async () =>
        {
            const app = await bootApp({ installTables: true });
            const caseStart = Clock.now();
            const olderFailure = caseStart.minus(Duration.ofHours(2));
            const newerFailure = caseStart.minus(Duration.ofHours(1));

            // The newer failure has the lower id, so the order shown can only
            // come from when each failed.
            await failThroughDriver(app.driver, envelopeAt(olderFailure, { id: TestJobEnvelopes.idAt(2), queue: "labels" }), olderFailure);
            await failThroughDriver(app.driver, runOnceEnvelopeAt(newerFailure, 1), newerFailure, {
                kind: JobFailureKind.OutcomeUnknown,
                errorClass: "JobWorkerLostError",
                errorMessage: "The worker was lost while the job ran.",
            });

            const run = await runCommand(app.composedRoot, ["queue:failed", "--connection=database"]);

            run.expectExitCode(0);
            expect(tableWithHeaders(run.standardOutput, FAILED_TABLE_HEADERS).rows).toEqual([
                [
                    TestJobEnvelopes.idAt(1),
                    CONTRACT_QUALIFIED_NAME,
                    "default",
                    "1 (runs once)",
                    "unknown",
                    newerFailure.toIso({ precision: "seconds" }),
                    "JobWorkerLostError: The worker was lost while the job ran.",
                ],
                [
                    TestJobEnvelopes.idAt(2),
                    CONTRACT_QUALIFIED_NAME,
                    "labels",
                    "1",
                    "failed",
                    olderFailure.toIso({ precision: "seconds" }),
                    "ParcelLabelError: The parcel's label could not be printed.",
                ],
            ]);
            expect(run.standardOutput).not.toContain(TestJobEnvelopes.JOB_KEY);
            expect(run.standardOutput).toContain(UNKNOWN_OUTCOME_NOTE);
            expect(run.standardError).toBe("");
        }, CASE_TIMEOUT_MS);

        liveTest("--unknown lists only the jobs whose outcome is unknown, since only those may have done their work", async () =>
        {
            const app = await bootApp({ installTables: true });
            const failedAt = Clock.now().minus(Duration.ofMinutes(10));

            await failThroughDriver(app.driver, envelopeAt(failedAt, { id: TestJobEnvelopes.idAt(1) }), failedAt);
            await failThroughDriver(app.driver, runOnceEnvelopeAt(failedAt, 2), failedAt, { kind: JobFailureKind.OutcomeUnknown });
            await failThroughDriver(app.driver, envelopeAt(failedAt, { id: TestJobEnvelopes.idAt(3) }), failedAt);

            const run = await runCommand(app.composedRoot, ["queue:failed", "--connection=database", "--unknown"]);
            const rows = tableWithHeaders(run.standardOutput, FAILED_TABLE_HEADERS).rows;

            run.expectExitCode(0);
            expect(rows.map((row) => [row[0], row[4]])).toEqual([[TestJobEnvelopes.idAt(2), "unknown"]]);
            expect(run.standardOutput).toContain(UNKNOWN_OUTCOME_NOTE);
        }, CASE_TIMEOUT_MS);

        liveTest("a list with no unknown outcome carries no note about them, and an empty list says so, in its own words under --unknown", async () =>
        {
            const app = await bootApp({ installTables: true });
            const empty = await runCommand(app.composedRoot, ["queue:failed", "--connection=database"]);
            const failedAt = Clock.now().minus(Duration.ofMinutes(10));

            await failThroughDriver(app.driver, envelopeAt(failedAt, { id: TestJobEnvelopes.idAt(1) }), failedAt);

            const plainFailure = await runCommand(app.composedRoot, ["queue:failed", "--connection=database"]);
            const noUnknownOutcome = await runCommand(app.composedRoot, ["queue:failed", "--connection=database", "--unknown"]);

            empty.expectExitCode(0);
            expect(empty.standardOutput).toBe("Queue connection 'database' has no failed jobs.\n");
            plainFailure.expectExitCode(0);
            expect(tableWithHeaders(plainFailure.standardOutput, FAILED_TABLE_HEADERS).rows).toHaveLength(1);
            expect(plainFailure.standardOutput).not.toContain("An unknown outcome means");
            noUnknownOutcome.expectExitCode(0);
            expect(noUnknownOutcome.standardOutput).toBe("No failed job on queue connection 'database' has an unknown outcome.\n");
        }, CASE_TIMEOUT_MS);

        liveTest("--connection reads that connection's own failed jobs table, and no other's", async () =>
        {
            const app = await bootApp({ installTables: true });
            const failedAt = Clock.now().minus(Duration.ofMinutes(10));

            await (await app.queues.tableInstallerFor("reports")).install();
            await failThroughDriver(app.driver, envelopeAt(failedAt, { id: TestJobEnvelopes.idAt(1) }), failedAt);
            await failThroughDriver(
                await app.queues.workableDriverFor("reports"),
                envelopeAt(failedAt, { id: TestJobEnvelopes.idAt(2) }),
                failedAt
            );

            const onDatabase = await runCommand(app.composedRoot, ["queue:failed", "--connection=database"]);
            const onReports = await runCommand(app.composedRoot, ["queue:failed", "--connection=reports"]);

            onDatabase.expectExitCode(0);
            onReports.expectExitCode(0);
            expect(tableWithHeaders(onDatabase.standardOutput, FAILED_TABLE_HEADERS).rows.map((row) => row[0])).toEqual([
                TestJobEnvelopes.idAt(1),
            ]);
            expect(tableWithHeaders(onReports.standardOutput, FAILED_TABLE_HEADERS).rows.map((row) => row[0])).toEqual([
                TestJobEnvelopes.idAt(2),
            ]);
        }, CASE_TIMEOUT_MS);

        liveTest("lists the newest 50 by default, and --limit lists the newest it names, each saying more may be listed only when older failures were left out", async () =>
        {
            const app = await bootApp({ installTables: true });
            const caseStart = Clock.now();

            // Job n failed n seconds before the case started, so job 1 is
            // the newest and job 51 the oldest.
            for (let sequence = 1; sequence <= 51; sequence += 1)
            {
                const failedAt = caseStart.minus(Duration.ofSeconds(sequence));

                await failThroughDriver(app.driver, envelopeAt(failedAt, { id: TestJobEnvelopes.idAt(sequence) }), failedAt);
            }

            const byDefault = await runCommand(app.composedRoot, ["queue:failed", "--connection=database"]);
            const limitedToTwo = await runCommand(app.composedRoot, ["queue:failed", "--connection=database", "--limit=2"]);
            const exactlyTheCount = await runCommand(app.composedRoot, ["queue:failed", "--connection=database", "--limit=51"]);
            const pastTheCount = await runCommand(app.composedRoot, ["queue:failed", "--connection=database", "--limit=52"]);

            byDefault.expectExitCode(0);
            expect(tableWithHeaders(byDefault.standardOutput, FAILED_TABLE_HEADERS).rows.map((row) => row[0])).toEqual(
                Array.from({ length: 50 }, (_, index) => TestJobEnvelopes.idAt(index + 1))
            );
            expect(byDefault.standardOutput).toContain("Showing the newest 50. Pass --limit to see more.");

            limitedToTwo.expectExitCode(0);
            expect(tableWithHeaders(limitedToTwo.standardOutput, FAILED_TABLE_HEADERS).rows.map((row) => row[0])).toEqual([
                TestJobEnvelopes.idAt(1),
                TestJobEnvelopes.idAt(2),
            ]);
            expect(limitedToTwo.standardOutput).toContain("Showing the newest 2. Pass --limit to see more.");

            // Regression: a limit the failures exactly filled said more could
            // be listed, though none were left out.
            exactlyTheCount.expectExitCode(0);
            expect(tableWithHeaders(exactlyTheCount.standardOutput, FAILED_TABLE_HEADERS).rows).toHaveLength(51);
            expect(exactlyTheCount.standardOutput).not.toContain("Showing the newest");

            pastTheCount.expectExitCode(0);
            expect(tableWithHeaders(pastTheCount.standardOutput, FAILED_TABLE_HEADERS).rows).toHaveLength(51);
            expect(pastTheCount.standardOutput).not.toContain("Showing the newest");
        }, CASE_TIMEOUT_MS);

        // Regression: the failure time was read as a date, so one row whose
        // time no date can hold made queue:failed fail and list nothing.
        liveTest("a failure time edited to one no date can hold shows as unreadable, and every row is still listed", async () =>
        {
            const app = await bootApp({ installTables: true });
            const caseStart = Clock.now();

            for (const sequence of [1, 2])
            {
                const failedAt = caseStart.minus(Duration.ofSeconds(sequence));

                await failThroughDriver(app.driver, envelopeAt(failedAt, { id: TestJobEnvelopes.idAt(sequence) }), failedAt);
            }

            await harness.adminExecute(
                `update ${QueueLiveApp.wholeTableOf(harness, "failed_jobs")} set failed_at = 'infinity'::timestamptz where id = $1`,
                [TestJobEnvelopes.idAt(2)]
            );

            const run = await runCommand(app.composedRoot, ["queue:failed", "--connection=database"]);
            const table = tableWithHeaders(run.standardOutput, FAILED_TABLE_HEADERS);
            const failedAtColumn = FAILED_TABLE_HEADERS.indexOf("Failed at");

            run.expectExitCode(0);
            expect(table.rows).toHaveLength(2);
            expect(rowStartingWith(table, TestJobEnvelopes.idAt(2))[failedAtColumn]).toBe("unreadable");
            expect(rowStartingWith(table, TestJobEnvelopes.idAt(1))[failedAtColumn]).toBe(
                caseStart.minus(Duration.ofSeconds(1)).toIso({ precision: "seconds" })
            );
        }, CASE_TIMEOUT_MS);

        // A limit is a count of rows, so its honest domain is a whole number
        // from 1 to the largest safe integer, written in ASCII digits with no
        // sign, exponent or leading zero.
        liveTest.each([
            ["zero", "0"],
            ["a negative number", "-1"],
            ["a fraction", "1.5"],
            ["an exponent", "1e3"],
            ["Infinity", "Infinity"],
            ["NaN", "NaN"],
            ["an empty value", ""],
            ["a leading zero", "05"],
            ["a plus sign", "+5"],
            ["one past the largest safe integer", "9007199254740992"],
            ["an Arabic-Indic digit", "١"],
            ["a fullwidth digit", "７"],
            ["a number with a space after it", "5 "],
        ])("--limit given %s exits 2, naming the value it got, and lists nothing", async (_label, limitValue) =>
        {
            const app = await bootApp({ installTables: true });
            const run = await runCommand(app.composedRoot, ["queue:failed", "--connection=database", `--limit=${limitValue}`]);

            run.expectExitCode(2);
            expect(run.standardError).toBe(`--limit must be a whole number of at least 1, got '${limitValue}'.\n`);
            expect(run.standardOutput).toBe("");
        }, CASE_TIMEOUT_MS);

        liveTest("--limit echoes a refused value on one line, with its control characters and line breaks removed", async () =>
        {
            const app = await bootApp({ installTables: true });
            const run = await runCommand(app.composedRoot, ["queue:failed", "--connection=database", "--limit=\u001b[31m9\u0007\nspoofed\tline"]);

            run.expectExitCode(2);
            // The console's default handler keeps a failure's line breaks and
            // tabs, so only the command's own sanitise keeps the echo on one line.
            expect(run.standardError).toBe("--limit must be a whole number of at least 1, got '[31m9spoofedline'.\n");
            expectNoControlCharacters(run);
        }, CASE_TIMEOUT_MS);

        liveTest("--limit takes the largest safe integer, the edge of the counts a number holds exactly", async () =>
        {
            const app = await bootApp({ installTables: true });
            const failedAt = Clock.now().minus(Duration.ofMinutes(10));

            await failThroughDriver(app.driver, envelopeAt(failedAt, { id: TestJobEnvelopes.idAt(1) }), failedAt);

            const run = await runCommand(app.composedRoot, ["queue:failed", "--connection=database", `--limit=${Number.MAX_SAFE_INTEGER}`]);

            run.expectExitCode(0);
            expect(tableWithHeaders(run.standardOutput, FAILED_TABLE_HEADERS).rows).toHaveLength(1);
        }, CASE_TIMEOUT_MS);

        // The mark is what tells one of the framework's own jobs from an
        // application job of the same name.
        liveTest("a framework job is marked as the framework's, on the framework's queue, while an application job of the same name is not", async () =>
        {
            const app = await bootApp({ installTables: true });
            const failedAt = Clock.now().minus(Duration.ofMinutes(10));

            await failThroughDriver(
                app.driver,
                envelopeAt(failedAt, { id: TestJobEnvelopes.idAt(1), kind: "framework", job: PRUNE_JOB_KEY, queue: FRAMEWORK_QUEUE }),
                failedAt
            );
            await failThroughDriver(
                app.driver,
                envelopeAt(failedAt, {
                    id: TestJobEnvelopes.idAt(2),
                    job: "modules/Ops/Application/Jobs/PruneFinishedJobsJob.ts#PruneFinishedJobsJob",
                }),
                failedAt
            );

            const run = await runCommand(app.composedRoot, ["queue:failed", "--connection=database"]);
            const table = tableWithHeaders(run.standardOutput, FAILED_TABLE_HEADERS);

            run.expectExitCode(0);
            expect(rowStartingWith(table, TestJobEnvelopes.idAt(1)).slice(1, 3)).toEqual([PRUNE_JOB_SHOWN, FRAMEWORK_QUEUE]);
            expect(rowStartingWith(table, TestJobEnvelopes.idAt(2)).slice(1, 3)).toEqual(["Ops:PruneFinishedJobsJob", "default"]);
        }, CASE_TIMEOUT_MS);

        // A row's job and queue can hold anything someone editing the jobs
        // table wrote, and such a row reaches the failed jobs table when a
        // worker fails it as unrunnable. An error message is whatever the
        // job's own exception said, a lone surrogate included. None of it
        // may move the cursor, recolour the terminal or end the row's line
        // early: a line break or tab in the error is shown as a space.
        liveTest("every value read from a row reaches the terminal with its control characters removed, while an emoji and an error's lone surrogate, stored as the replacement character, pass through as text", async () =>
        {
            const app = await bootApp({ installTables: true });
            const failedAt = Clock.now().minus(Duration.ofMinutes(10));

            await failThroughDriver(
                app.driver,
                envelopeAt(failedAt, {
                    id: TestJobEnvelopes.idAt(1),
                    job: `modules/Hist/Application/Jobs/HistJob.ts#Hist\u001b[31mJob\u0007${EMOJI}`,
                    queue: "in\u001b]0;owned\u0007box\u009b",
                }),
                failedAt,
                {
                    kind: JobFailureKind.Failed,
                    errorClass: "Hist\u001bError",
                    errorMessage: `clear\u001b[2J\rback\u0008\u007f\u0085 ${LONE_SURROGATE} first\nsecond\ttab ${EMOJI}`,
                }
            );

            const run = await runCommand(app.composedRoot, ["queue:failed", "--connection=database"]);
            const table = tableWithHeaders(run.standardOutput, FAILED_TABLE_HEADERS);

            run.expectExitCode(0);
            expectNoControlCharacters(run);
            expect(table.rows).toHaveLength(1);
            expect(table.rows[0]?.slice(1, 3)).toEqual([`Hist[31mJob${EMOJI}`, "in]0;ownedbox"]);
            expect(table.rows[0]?.[6]).toBe(`HistError: clear[2J back ${REPLACEMENT_CHARACTER} first second tab ${EMOJI}`);
        }, CASE_TIMEOUT_MS);

        // Regression: the row removed line breaks and tabs with the other
        // control characters, so `first\nsecond` was shown as `firstsecond`.
        liveTest("an error over several lines is shown on its row's one line, each run of line breaks and tabs written as one space, so the words either side stay apart", async () =>
        {
            const app = await bootApp({ installTables: true });
            const failedAt = Clock.now().minus(Duration.ofMinutes(10));

            await failThroughDriver(app.driver, envelopeAt(failedAt, { id: TestJobEnvelopes.idAt(1) }), failedAt, {
                kind: JobFailureKind.Failed,
                errorClass: "HistError",
                errorMessage: "first line\nsecond line\r\nthird\r\n\t\tindented\ttabbed\rreturned",
            });

            const run = await runCommand(app.composedRoot, ["queue:failed", "--connection=database"]);
            const table = tableWithHeaders(run.standardOutput, FAILED_TABLE_HEADERS);

            run.expectExitCode(0);
            expect(table.rows).toHaveLength(1);
            expect(table.rows[0]?.[6]).toBe("HistError: first line second line third indented tabbed returned");
        }, CASE_TIMEOUT_MS);

        // Cut by code units, the emoji that is the 120th code point would be
        // split, leaving a lone high surrogate on the terminal.
        liveTest("an error longer than 120 code points is cut at the 120th and marked as cut, never splitting a character in two, and one of exactly 120 is shown whole", async () =>
        {
            const app = await bootApp({ installTables: true });
            const failedAt = Clock.now().minus(Duration.ofMinutes(10));
            const errorClass = "HistError";
            // `HistError: ` is 11 code points, so 108 more put the emoji 120th.
            const cutMessage = `${"x".repeat(108)}${EMOJI}and the rest of a long message`;
            const wholeMessage = `${"y".repeat(108)}${EMOJI}`;

            await failThroughDriver(app.driver, envelopeAt(failedAt, { id: TestJobEnvelopes.idAt(1) }), failedAt, {
                kind: JobFailureKind.Failed,
                errorClass: errorClass,
                errorMessage: cutMessage,
            });
            await failThroughDriver(app.driver, envelopeAt(failedAt, { id: TestJobEnvelopes.idAt(2) }), failedAt, {
                kind: JobFailureKind.Failed,
                errorClass: errorClass,
                errorMessage: wholeMessage,
            });

            const run = await runCommand(app.composedRoot, ["queue:failed", "--connection=database"]);
            const table = tableWithHeaders(run.standardOutput, FAILED_TABLE_HEADERS);

            run.expectExitCode(0);
            expect(rowStartingWith(table, TestJobEnvelopes.idAt(1))[6]).toBe(`${errorClass}: ${"x".repeat(108)}${EMOJI}…`);
            expect(rowStartingWith(table, TestJobEnvelopes.idAt(2))[6]).toBe(`${errorClass}: ${wholeMessage}`);
            expect(run.standardOutput.includes(REPLACEMENT_CHARACTER)).toBe(false);
        }, CASE_TIMEOUT_MS);
    });

    describe("queue:retry", () =>
    {
        liveTest("a named failed job is put back on its queue, keeping its id, and the command says how many went back on which connection", async () =>
        {
            const app = await bootApp({ installTables: true });
            const failedAt = Clock.now().minus(Duration.ofMinutes(10));

            await failThroughDriver(app.driver, envelopeAt(failedAt, { id: TestJobEnvelopes.idAt(1), queue: "labels" }), failedAt);

            const run = await runCommand(app.composedRoot, ["queue:retry", TestJobEnvelopes.idAt(1), "--connection=database"]);

            run.expectExitCode(0);
            expect(run.standardOutput).toBe("Put 1 failed job(s) back on their queues on 'database'.\n");
            expect(run.standardError).toBe("");
            expect(await rowCountOf("failed_jobs")).toBe(0);
            expect(await rowCountOf("jobs", "id = $1 and queue = 'labels' and attempts = 0", [TestJobEnvelopes.idAt(1)])).toBe(1);
        }, CASE_TIMEOUT_MS);

        liveTest("a runOnce job named without --force stays where it is, and the command exits 1, saying it may already have done its work and that --force retries it", async () =>
        {
            const app = await bootApp({ installTables: true });
            const failedAt = Clock.now().minus(Duration.ofMinutes(10));

            await failThroughDriver(app.driver, runOnceEnvelopeAt(failedAt, 1), failedAt, { kind: JobFailureKind.OutcomeUnknown });

            const run = await runCommand(app.composedRoot, ["queue:retry", TestJobEnvelopes.idAt(1), "--connection=database"]);

            run.expectExitCode(1);
            expect(run.standardError).toBe(`Left 1 ${RUN_ONCE_WARNING_TAIL}\n`);
            expect(run.standardOutput).toBe("");
            expect(await rowCountOf("failed_jobs")).toBe(1);
            expect(await rowCountOf("jobs")).toBe(0);
        }, CASE_TIMEOUT_MS);

        liveTest("--force puts a named runOnce job back, still runOnce, with its claimed start cleared, so it runs at most once from there", async () =>
        {
            const app = await bootApp({ installTables: true });
            const failedAt = Clock.now().minus(Duration.ofMinutes(10));

            await failThroughDriver(app.driver, runOnceEnvelopeAt(failedAt, 1), failedAt, { kind: JobFailureKind.OutcomeUnknown });

            const run = await runCommand(app.composedRoot, ["queue:retry", TestJobEnvelopes.idAt(1), "--force", "--connection=database"]);

            run.expectExitCode(0);
            expect(run.standardOutput).toBe("Put 1 failed job(s) back on their queues on 'database'.\n");
            expect(run.standardError).toBe("");
            expect(await rowCountOf("jobs", "id = $1 and run_once and started_at is null", [TestJobEnvelopes.idAt(1)])).toBe(1);
        }, CASE_TIMEOUT_MS);

        liveTest("--all puts back every failed job but the runOnce ones, says how many it left, and exits 0, since leaving them is what --all asks", async () =>
        {
            const app = await bootApp({ installTables: true });
            const failedAt = Clock.now().minus(Duration.ofMinutes(10));

            await failThroughDriver(app.driver, envelopeAt(failedAt, { id: TestJobEnvelopes.idAt(1) }), failedAt);
            await failThroughDriver(app.driver, runOnceEnvelopeAt(failedAt, 2), failedAt, { kind: JobFailureKind.OutcomeUnknown });
            await failThroughDriver(app.driver, runOnceEnvelopeAt(failedAt, 3), failedAt, { kind: JobFailureKind.OutcomeUnknown });
            await failThroughDriver(app.driver, envelopeAt(failedAt, { id: TestJobEnvelopes.idAt(4) }), failedAt);

            const run = await runCommand(app.composedRoot, ["queue:retry", "--all", "--connection=database"]);

            run.expectExitCode(0);
            expect(run.standardOutput).toBe("Put 2 failed job(s) back on their queues on 'database'.\n");
            expect(run.standardError).toBe(`Left 2 ${RUN_ONCE_WARNING_TAIL}\n`);
            expect(await rowCountOf("failed_jobs", "run_once")).toBe(2);
            expect(await rowCountOf("failed_jobs")).toBe(2);
        }, CASE_TIMEOUT_MS);

        liveTest("--all --force puts back every failed job, the runOnce ones included, with no warning", async () =>
        {
            const app = await bootApp({ installTables: true });
            const failedAt = Clock.now().minus(Duration.ofMinutes(10));

            await failThroughDriver(app.driver, envelopeAt(failedAt, { id: TestJobEnvelopes.idAt(1) }), failedAt);
            await failThroughDriver(app.driver, runOnceEnvelopeAt(failedAt, 2), failedAt, { kind: JobFailureKind.OutcomeUnknown });

            const run = await runCommand(app.composedRoot, ["queue:retry", "--all", "--force", "--connection=database"]);

            run.expectExitCode(0);
            expect(run.standardOutput).toBe("Put 2 failed job(s) back on their queues on 'database'.\n");
            expect(run.standardError).toBe("");
            expect(await rowCountOf("failed_jobs")).toBe(0);
        }, CASE_TIMEOUT_MS);

        liveTest("--all with no failed jobs says the connection has none to retry, and exits 0", async () =>
        {
            const app = await bootApp({ installTables: true });
            const run = await runCommand(app.composedRoot, ["queue:retry", "--all", "--connection=database"]);

            run.expectExitCode(0);
            expect(run.standardOutput).toBe("Queue connection 'database' has no failed jobs to retry.\n");
            expect(run.standardError).toBe("");
        }, CASE_TIMEOUT_MS);

        liveTest("--job puts back every failed job of the class it names, on whichever queue each was, and leaves another module's class of the same name", async () =>
        {
            const app = await bootApp({ installTables: true });
            const failedAt = Clock.now().minus(Duration.ofMinutes(10));

            await failThroughDriver(app.driver, envelopeAt(failedAt, { id: TestJobEnvelopes.idAt(1), queue: "labels" }), failedAt);
            await failThroughDriver(app.driver, envelopeAt(failedAt, { id: TestJobEnvelopes.idAt(2) }), failedAt);
            await failThroughDriver(app.driver, envelopeAt(failedAt, { id: TestJobEnvelopes.idAt(3), job: OTHER_MODULE_JOB_KEY }), failedAt);

            const run = await runCommand(app.composedRoot, ["queue:retry", `--job=${CONTRACT_QUALIFIED_NAME}`, "--connection=database"]);

            run.expectExitCode(0);
            expect(run.standardOutput).toBe("Put 2 failed job(s) of 'Contract:ContractJob' back on their queues on 'database'.\n");
            expect(run.standardError).toBe("");
            expect(await rowCountOf("jobs", "attempts = 0 and job = $1", [TestJobEnvelopes.JOB_KEY])).toBe(2);
            expect(await rowCountOf("failed_jobs", "id = $1", [TestJobEnvelopes.idAt(3)])).toBe(1);
            expect(await rowCountOf("failed_jobs")).toBe(1);
        }, CASE_TIMEOUT_MS);

        liveTest("--job takes its value as the next argument too", async () =>
        {
            const app = await bootApp({ installTables: true });
            const failedAt = Clock.now().minus(Duration.ofMinutes(10));

            await failThroughDriver(app.driver, envelopeAt(failedAt, { id: TestJobEnvelopes.idAt(1) }), failedAt);

            const run = await runCommand(app.composedRoot, ["queue:retry", "--job", CONTRACT_QUALIFIED_NAME, "--connection=database"]);

            run.expectExitCode(0);
            expect(run.standardOutput).toBe("Put 1 failed job(s) of 'Contract:ContractJob' back on their queues on 'database'.\n");
            expect(await rowCountOf("failed_jobs")).toBe(0);
        }, CASE_TIMEOUT_MS);

        liveTest("--job leaves the class's runOnce jobs, says how many, and exits 0, as --all does, and --job --force puts them back", async () =>
        {
            const app = await bootApp({ installTables: true });
            const failedAt = Clock.now().minus(Duration.ofMinutes(10));

            await failThroughDriver(app.driver, envelopeAt(failedAt, { id: TestJobEnvelopes.idAt(1) }), failedAt);
            await failThroughDriver(app.driver, runOnceEnvelopeAt(failedAt, 2), failedAt, { kind: JobFailureKind.OutcomeUnknown });

            const run = await runCommand(app.composedRoot, ["queue:retry", `--job=${CONTRACT_QUALIFIED_NAME}`, "--connection=database"]);

            run.expectExitCode(0);
            expect(run.standardOutput).toBe("Put 1 failed job(s) of 'Contract:ContractJob' back on their queues on 'database'.\n");
            expect(run.standardError).toBe(`Left 1 ${RUN_ONCE_WARNING_TAIL}\n`);
            expect(await rowCountOf("failed_jobs", "run_once")).toBe(1);

            // Only the runOnce job is left of the class: nothing goes back,
            // and the warning is the whole of what is said.
            const secondRun = await runCommand(app.composedRoot, ["queue:retry", `--job=${CONTRACT_QUALIFIED_NAME}`, "--connection=database"]);

            secondRun.expectExitCode(0);
            expect(secondRun.standardOutput).toBe("");
            expect(secondRun.standardError).toBe(`Left 1 ${RUN_ONCE_WARNING_TAIL}\n`);

            const forcedRun = await runCommand(app.composedRoot, ["queue:retry", `--job=${CONTRACT_QUALIFIED_NAME}`, "--force", "--connection=database"]);

            forcedRun.expectExitCode(0);
            expect(forcedRun.standardOutput).toBe("Put 1 failed job(s) of 'Contract:ContractJob' back on their queues on 'database'.\n");
            expect(forcedRun.standardError).toBe("");
            expect(await rowCountOf("jobs", "id = $1 and run_once and started_at is null", [TestJobEnvelopes.idAt(2)])).toBe(1);
        }, CASE_TIMEOUT_MS);

        liveTest("--job naming a mistyped class retries nothing and exits 1, suggesting the name it is close to and listing the names that have failed jobs, with how many each", async () =>
        {
            const app = await bootApp({ installTables: true });
            const failedAt = Clock.now().minus(Duration.ofMinutes(10));

            await failThroughDriver(app.driver, envelopeAt(failedAt, { id: TestJobEnvelopes.idAt(1) }), failedAt);
            await failThroughDriver(app.driver, envelopeAt(failedAt, { id: TestJobEnvelopes.idAt(2) }), failedAt);
            await failThroughDriver(app.driver, envelopeAt(failedAt, { id: TestJobEnvelopes.idAt(3), job: OTHER_MODULE_JOB_KEY }), failedAt);

            const run = await runCommand(app.composedRoot, ["queue:retry", "--job=Contract:ContratJob", "--connection=database"]);

            run.expectExitCode(1);
            expect(run.standardError).toBe(
                "No failed job on queue connection 'database' has the class 'Contract:ContratJob'. Did you mean Contract:ContractJob?\n" +
                "The failed jobs on 'database' are of: Contract:ContractJob (2 jobs), Parcels:ContractJob (1 job).\n"
            );
            expect(run.standardOutput).toBe("");
            expect(await rowCountOf("failed_jobs")).toBe(3);
            expect(await rowCountOf("jobs")).toBe(0);
        }, CASE_TIMEOUT_MS);

        liveTest("--job naming a class far from every failed job's suggests none, and still lists the names there are", async () =>
        {
            const app = await bootApp({ installTables: true });
            const failedAt = Clock.now().minus(Duration.ofMinutes(10));

            await failThroughDriver(app.driver, envelopeAt(failedAt, { id: TestJobEnvelopes.idAt(1) }), failedAt);

            const run = await runCommand(app.composedRoot, ["queue:retry", "--job=Billing:ChargeCardJob", "--connection=database"]);

            run.expectExitCode(1);
            expect(run.standardError).toBe(
                "No failed job on queue connection 'database' has the class 'Billing:ChargeCardJob'.\n" +
                "The failed jobs on 'database' are of: Contract:ContractJob (1 job).\n"
            );
            expect(run.standardOutput).toBe("");
            expect(await rowCountOf("failed_jobs")).toBe(1);
        }, CASE_TIMEOUT_MS);

        liveTest("--job with no failed jobs on the connection says the connection has none, and exits 1, since the class named was not retried", async () =>
        {
            const app = await bootApp({ installTables: true });
            const run = await runCommand(app.composedRoot, ["queue:retry", `--job=${CONTRACT_QUALIFIED_NAME}`, "--connection=database"]);

            run.expectExitCode(1);
            expect(run.standardError).toBe(
                "No failed job on queue connection 'database' has the class 'Contract:ContractJob': the connection has no failed jobs.\n"
            );
            expect(run.standardOutput).toBe("");
        }, CASE_TIMEOUT_MS);

        liveTest("--job counts apart the failed jobs whose class it cannot name, and says to retry those by id", async () =>
        {
            const app = await bootApp({ installTables: true });
            const failedAt = Clock.now().minus(Duration.ofMinutes(10));

            // A class outside modules/ and shared/, and a key only someone
            // editing a row could write: its control characters keep it
            // from being a name, so they never reach the terminal.
            await failThroughDriver(app.driver, envelopeAt(failedAt, { id: TestJobEnvelopes.idAt(1), job: "bootstrap/Jobs/WarmCacheJob.ts#WarmCacheJob" }), failedAt);
            await failThroughDriver(app.driver, envelopeAt(failedAt, { id: TestJobEnvelopes.idAt(2), job: "modules/Contract/Jobs/Odd.ts#Odd\u001b[2JJob" }), failedAt);

            const run = await runCommand(app.composedRoot, ["queue:retry", `--job=${CONTRACT_QUALIFIED_NAME}`, "--connection=database"]);

            run.expectExitCode(1);
            expectNoControlCharacters(run);
            expect(run.standardError).toBe(
                "No failed job on queue connection 'database' has the class 'Contract:ContractJob'.\n" +
                "2 more failed job(s) there have a class --job cannot name, such as one declared outside modules/ and shared/. " +
                "Retry those by id.\n"
            );
            expect(run.standardOutput).toBe("");
            expect(await rowCountOf("failed_jobs")).toBe(2);
        }, CASE_TIMEOUT_MS);

        liveTest("--job retries on the connection --connection names, and reads no other connection's failed jobs", async () =>
        {
            const app = await bootApp({ installTables: true });
            const failedAt = Clock.now().minus(Duration.ofMinutes(10));

            await (await app.queues.tableInstallerFor("reports")).install();
            await failThroughDriver(app.driver, envelopeAt(failedAt, { id: TestJobEnvelopes.idAt(1) }), failedAt);
            await failThroughDriver(await app.queues.workableDriverFor("reports"), envelopeAt(failedAt, { id: TestJobEnvelopes.idAt(2) }), failedAt);

            const run = await runCommand(app.composedRoot, ["queue:retry", `--job=${CONTRACT_QUALIFIED_NAME}`, "--connection=reports"]);

            run.expectExitCode(0);
            expect(run.standardOutput).toBe("Put 1 failed job(s) of 'Contract:ContractJob' back on their queues on 'reports'.\n");
            expect(await rowCountOf("hist_reports_failed_jobs")).toBe(0);
            expect(await rowCountOf("failed_jobs", "id = $1", [TestJobEnvelopes.idAt(1)])).toBe(1);
        }, CASE_TIMEOUT_MS);

        // Run with the tables absent: a refusal made after the tables were
        // checked would name the missing tables instead.
        liveTest.each([
            ["ids and --all together", [TestJobEnvelopes.idAt(1), "--all"], ONE_SELECTION_REFUSAL],
            ["ids and --job together", [TestJobEnvelopes.idAt(1), `--job=${CONTRACT_QUALIFIED_NAME}`], ONE_SELECTION_REFUSAL],
            ["--job and --all together", [`--job=${CONTRACT_QUALIFIED_NAME}`, "--all"], ONE_SELECTION_REFUSAL],
            ["ids, --job and --all together", [TestJobEnvelopes.idAt(1), `--job=${CONTRACT_QUALIFIED_NAME}`, "--all"], ONE_SELECTION_REFUSAL],
            [
                "no ids, --job or --all",
                [],
                "Name the ids of the failed jobs to retry, pass --job=<Module>:<ClassName> to retry every failed job of " +
                "one class, or pass --all to retry every one.",
            ],
            ["--job naming a class with no module", ["--job=ContractJob"], `${JOB_NAME_FORM} 'ContractJob' names no module.`],
            ["--job naming a module with no class", ["--job=Contract:"], `${JOB_NAME_FORM} 'Contract:' is not in that form.`],
            ["--job given a class key", [`--job=${TestJobEnvelopes.JOB_KEY}`], `${JOB_NAME_FORM} '${TestJobEnvelopes.JOB_KEY}' is not in that form.`],
            ["--job given two colons", ["--job=Contract:Contract:Job"], `${JOB_NAME_FORM} 'Contract:Contract:Job' is not in that form.`],
            // The console's default handler keeps a failure's line breaks and
            // tabs, so only the command's own sanitise keeps the echo on one line.
            [
                "--job given control characters and a line break, which are echoed on one line without them",
                ["--job=\u001b[2JContract:Con\u0007tract\nspoofed\tJob\u009b"],
                `${JOB_NAME_FORM} '[2JContract:ContractspoofedJob' is not in that form.`,
            ],
        ] as const)("%s exit 2 with what to pass instead, before any table is read", async (_label, retryArguments, refusal) =>
        {
            const app = await bootApp({ installTables: false });
            const run = await runCommand(app.composedRoot, ["queue:retry", ...retryArguments, "--connection=database"]);

            run.expectExitCode(2);
            expect(run.standardError).toBe(`${refusal}\n`);
            expect(run.standardOutput).toBe("");
        }, CASE_TIMEOUT_MS);

        // Only the failed jobs table is searched, so the id of a job still
        // waiting, of one that finished, or of a failed job on another
        // connection is not found, however real a job it names.
        liveTest("each id is judged on its own: the failed job named in upper case and again in lower case goes back once, while a malformed id and the ids of rows in other tables are named as not found, in the order given, and the command exits 1", async () =>
        {
            const app = await bootApp({ installTables: true });
            const caseStart = Clock.now();
            const failedAt = caseStart.minus(Duration.ofMinutes(10));
            // An id with hex letters in it, so its upper-case spelling differs.
            const failedId = TestJobEnvelopes.idAt(0xabcdef);
            const waitingId = TestJobEnvelopes.idAt(0xabcdf0);
            const finishedId = TestJobEnvelopes.idAt(0xabcdf1);
            const otherConnectionId = TestJobEnvelopes.idAt(0xabcdf2);

            await (await app.queues.tableInstallerFor("reports")).install();
            await finishThroughDriver(app.driver, envelopeAt(failedAt, { id: finishedId }), failedAt);
            await failThroughDriver(app.driver, envelopeAt(failedAt, { id: failedId }), failedAt);
            await failThroughDriver(await app.queues.workableDriverFor("reports"), envelopeAt(failedAt, { id: otherConnectionId }), failedAt);
            await app.driver.push(envelopeAt(caseStart, { id: waitingId, queue: "waiting" }));

            const run = await runCommand(app.composedRoot, [
                "queue:retry",
                "not-a-uuid",
                failedId.toUpperCase(),
                waitingId,
                failedId,
                finishedId,
                otherConnectionId,
                "--connection=database",
            ]);

            run.expectExitCode(1);
            expect(run.standardOutput).toBe("Put 1 failed job(s) back on their queues on 'database'.\n");
            expect(run.standardError).toBe(`No failed job has the id(s): not-a-uuid, ${waitingId}, ${finishedId}, ${otherConnectionId}.\n`);
            expect(await rowCountOf("jobs", "id = $1", [failedId])).toBe(1);
            expect(await rowCountOf("jobs", "id = $1 and queue = 'waiting' and attempts = 0", [waitingId])).toBe(1);
            expect(await rowCountOf("finished_jobs", "id = $1", [finishedId])).toBe(1);
            expect(await rowCountOf("hist_reports_failed_jobs", "id = $1", [otherConnectionId])).toBe(1);
        }, CASE_TIMEOUT_MS);

        liveTest("an id that is not found is echoed with its control characters removed, and with nothing retried there is neither a success line nor word that the connection has none to retry", async () =>
        {
            const app = await bootApp({ installTables: true });
            const failedAt = Clock.now().minus(Duration.ofMinutes(10));

            await failThroughDriver(app.driver, envelopeAt(failedAt, { id: TestJobEnvelopes.idAt(1) }), failedAt);

            const run = await runCommand(app.composedRoot, ["queue:retry", "\u001b[2Jbad\u0007id\u009b", "--connection=database"]);

            run.expectExitCode(1);
            expectNoControlCharacters(run);
            expect(run.standardError).toBe("No failed job has the id(s): [2Jbadid.\n");
            expect(run.standardOutput).toBe("");
            expect(await rowCountOf("failed_jobs")).toBe(1);
        }, CASE_TIMEOUT_MS);

        liveTest("a named runOnce job and an id not found are both reported, and the command exits 1, while the named job that could go back went back", async () =>
        {
            const app = await bootApp({ installTables: true });
            const failedAt = Clock.now().minus(Duration.ofMinutes(10));
            const missingId = TestJobEnvelopes.idAt(99);

            await failThroughDriver(app.driver, envelopeAt(failedAt, { id: TestJobEnvelopes.idAt(1) }), failedAt);
            await failThroughDriver(app.driver, runOnceEnvelopeAt(failedAt, 2), failedAt, { kind: JobFailureKind.OutcomeUnknown });

            const run = await runCommand(app.composedRoot, [
                "queue:retry",
                TestJobEnvelopes.idAt(1),
                TestJobEnvelopes.idAt(2),
                missingId,
                "--connection=database",
            ]);

            run.expectExitCode(1);
            expect(run.standardOutput).toBe("Put 1 failed job(s) back on their queues on 'database'.\n");
            expect(run.standardError).toBe(`Left 1 ${RUN_ONCE_WARNING_TAIL}\nNo failed job has the id(s): ${missingId}.\n`);
            expect(await rowCountOf("failed_jobs", "id = $1", [TestJobEnvelopes.idAt(2)])).toBe(1);
        }, CASE_TIMEOUT_MS);
    });

    describe("queue:stats", () =>
    {
        liveTest("an empty connection holds no jobs, none failed and none finished, and the framework's prune entry is listed, marked as the framework's, with no run queued yet", async () =>
        {
            const app = await bootApp({ installTables: true });
            const run = await runCommand(app.composedRoot, ["queue:stats", "--connection=database"]);
            const scheduleRows = tableWithHeaders(run.standardOutput, SCHEDULE_TABLE_HEADERS).rows;

            run.expectExitCode(0);
            expect(nonEmptyLinesOf(run.standardOutput).slice(0, 4)).toEqual([
                "Queue connection 'database' holds no jobs.",
                "Failed jobs: 0.",
                "Finished jobs: kept for 7d 0h; none are held now.",
                "Scheduled jobs:",
            ]);
            expect(scheduleRows).toHaveLength(1);
            expect(scheduleRows[0]?.slice(0, 4)).toEqual([PRUNE_JOB_SHOWN, "0 * * * *", "UTC", "none yet"]);
            expect(scheduleRows[0]?.[4]).toMatch(NEXT_RUN_PATTERN);
            expect(run.standardOutput).toContain(
                "A worker for this connection queues each run as it comes due. A run that came due while no worker " +
                "was running is queued once when one next starts."
            );
            // No worker has recorded a run of the hourly prune entry, so its
            // most recent run is missed.
            expect(nonEmptyLinesOf(run.standardError).slice(0, 2)).toEqual([NO_WORKER_RUNNING_SCHEDULE_HEADLINE, NEVER_RECORDED_PRUNE_LINE]);
        }, CASE_TIMEOUT_MS);

        liveTest("shows each queue's ready, delayed, running and lapsed jobs with its oldest ready job's wait, then the jobs running now and those held by a lapsed lease, each with its worker and how long it has been held", async () =>
        {
            const app = await bootApp({ installTables: true });
            const caseStart = Clock.now();
            const runningId = TestJobEnvelopes.idAt(1);
            const lapsedId = TestJobEnvelopes.idAt(2);

            // The running job is held first, so the reservation after it,
            // made at an earlier time, cannot reclaim it: its lease runs
            // until 55 minutes after the case started.
            await app.driver.push(envelopeAt(caseStart.minus(Duration.ofHours(3)), { id: runningId, queue: "mail" }));
            await holdAt(app.driver, runningId, caseStart.minus(Duration.ofMinutes(5)), { workerId: "worker-mail", lease: Duration.ofHours(1) });
            await app.driver.push(envelopeAt(caseStart.minus(Duration.ofHours(4)), {
                id: lapsedId,
                kind: "framework",
                job: PRUNE_JOB_KEY,
                queue: FRAMEWORK_QUEUE,
            }));
            await holdAt(app.driver, lapsedId, caseStart.minus(Duration.ofMinutes(30)), { workerId: "worker-lost" });
            await app.driver.push(envelopeAt(caseStart.minus(Duration.ofHours(2)), { id: TestJobEnvelopes.idAt(3), queue: "mail" }));
            await app.driver.push(envelopeAt(caseStart.minus(Duration.ofMinutes(10)), { id: TestJobEnvelopes.idAt(4), queue: "mail" }));
            await app.driver.push(envelopeAt(caseStart.plus(Duration.ofHours(1)), { id: TestJobEnvelopes.idAt(5), queue: "mail" }));
            await app.driver.push(envelopeAt(caseStart.minus(Duration.ofSeconds(90)), { id: TestJobEnvelopes.idAt(6), queue: "reports" }));

            const run = await runCommand(app.composedRoot, ["queue:stats", "--connection=database"]);
            const queueTable = tableWithHeaders(run.standardOutput, QUEUE_TABLE_HEADERS);
            const runningRows = tableWithHeaders(run.standardOutput, RUNNING_TABLE_HEADERS).rows;
            const lapsedRows = tableWithHeaders(run.standardOutput, LAPSED_TABLE_HEADERS).rows;

            run.expectExitCode(0);
            expect(queueTable.rows.map((row) => row.slice(0, 5))).toEqual([
                ["mail", "2", "1", "1", "0"],
                ["reports", "1", "0", "0", "0"],
                [FRAMEWORK_QUEUE, "0", "0", "0", "1"],
            ]);
            expect(rowStartingWith(queueTable, "mail")[5]).toBe("2h 0m");
            expect(rowStartingWith(queueTable, "reports")[5]).toMatch(/^1m 3\ds$/u);
            expect(rowStartingWith(queueTable, FRAMEWORK_QUEUE)[5]).toBe("-");
            expect(runningRows.map((row) => row.slice(0, 5))).toEqual([[runningId, CONTRACT_QUALIFIED_NAME, "mail", "1", "worker-mail"]]);
            expect(runningRows[0]?.[5]).toMatch(/^5m \ds$/u);
            expect(lapsedRows.map((row) => row.slice(0, 5))).toEqual([
                [lapsedId, PRUNE_JOB_SHOWN, FRAMEWORK_QUEUE, "1", "worker-lost"],
            ]);
            expect(lapsedRows[0]?.[5]).toMatch(/^30m \ds$/u);
            expect(run.standardOutput).toContain(
                "Their workers were lost while running them. The next worker that looks for a job reclaims each one, " +
                "and runs or fails it as its options say."
            );
            expect(run.standardOutput.indexOf("Running now:")).toBeLessThan(run.standardOutput.indexOf("Held by a lapsed lease:"));
            // A job is running, so a worker is alive, however long the ready
            // jobs have waited.
            expect(run.standardError).not.toContain(NO_WORKER_TAKING_JOBS_HEADLINE);
        }, CASE_TIMEOUT_MS);

        liveTest("with no job held, it lists neither the running nor the lapsed table", async () =>
        {
            const app = await bootApp({ installTables: true });

            await app.driver.push(envelopeAt(Clock.now(), { id: TestJobEnvelopes.idAt(1) }));

            const run = await runCommand(app.composedRoot, ["queue:stats", "--connection=database"]);

            run.expectExitCode(0);
            expect(tableWithHeaders(run.standardOutput, QUEUE_TABLE_HEADERS).rows).toHaveLength(1);
            expect(run.standardOutput).not.toContain("Running now:");
            expect(run.standardOutput).not.toContain("Held by a lapsed lease:");
        }, CASE_TIMEOUT_MS);

        liveTest("counts the failed jobs, and those whose outcome is unknown apart, pointing at queue:failed --unknown", async () =>
        {
            const app = await bootApp({ installTables: true });
            const failedAt = Clock.now().minus(Duration.ofMinutes(10));

            await failThroughDriver(app.driver, envelopeAt(failedAt, { id: TestJobEnvelopes.idAt(1) }), failedAt);
            await failThroughDriver(app.driver, envelopeAt(failedAt, { id: TestJobEnvelopes.idAt(2) }), failedAt);

            const onlyFailed = await runCommand(app.composedRoot, ["queue:stats", "--connection=database"]);

            await failThroughDriver(app.driver, runOnceEnvelopeAt(failedAt, 3), failedAt, { kind: JobFailureKind.OutcomeUnknown });

            const withUnknownOutcome = await runCommand(app.composedRoot, ["queue:stats", "--connection=database"]);

            onlyFailed.expectExitCode(0);
            expect(nonEmptyLinesOf(onlyFailed.standardOutput)).toContain("Failed jobs: 2.");
            withUnknownOutcome.expectExitCode(0);
            expect(nonEmptyLinesOf(withUnknownOutcome.standardOutput)).toContain(
                "Failed jobs: 3, 1 with an unknown outcome (see queue:failed --unknown)."
            );
        }, CASE_TIMEOUT_MS);

        // An idle worker takes a ready job within its poll interval (200 ms
        // here), so a wait past that and the minute's margin, with nothing
        // running, means no worker is taking jobs from the queue. The queue
        // whose job has waited 20 seconds is within the margin.
        liveTest("ready jobs no worker is taking, with nothing running, are warned of: the queues whose oldest job waited past the poll interval and its margin, how many jobs, the longest wait and the commands that start a worker", async () =>
        {
            const app = await bootApp({ installTables: true });
            const caseStart = Clock.now();

            await app.driver.push(envelopeAt(caseStart.minus(Duration.ofHours(2)), { id: TestJobEnvelopes.idAt(1), queue: "mail" }));
            await app.driver.push(envelopeAt(caseStart.minus(Duration.ofMinutes(5)), { id: TestJobEnvelopes.idAt(2), queue: "mail" }));
            await app.driver.push(envelopeAt(caseStart.minus(Duration.ofSeconds(90)), { id: TestJobEnvelopes.idAt(3), queue: "reports" }));
            await app.driver.push(envelopeAt(caseStart.minus(Duration.ofSeconds(20)), { id: TestJobEnvelopes.idAt(4), queue: "fresh" }));
            await recordUpToDate(entryFor(app, PRUNE_JOB_NAME));

            const run = await runCommand(app.composedRoot, ["queue:stats", "--connection=database"]);

            run.expectExitCode(0);
            expect(nonEmptyLinesOf(run.standardError)).toEqual([
                NO_WORKER_TAKING_JOBS_HEADLINE,
                "3 ready job(s) on 'mail', 'reports' have waited up to 2h 0m, and no job on this connection is running. " +
                    "They will never run unless a worker is started for this connection: `bun voltis queue:work " +
                    "--connection=database`, or `bun voltis queue:start --connection=database`. A worker started with " +
                    "`--queue` takes jobs only from the queues it names.",
            ]);
        }, CASE_TIMEOUT_MS);

        liveTest("says how long finished jobs are kept and how long ago the oldest finished, with no note while pruning keeps up", async () =>
        {
            const app = await bootApp({ installTables: true });
            const finishedAt = Clock.now().minus(Duration.ofHours(3));

            await finishThroughDriver(app.driver, envelopeAt(finishedAt, { id: TestJobEnvelopes.idAt(1) }), finishedAt);

            const run = await runCommand(app.composedRoot, ["queue:stats", "--connection=database"]);

            run.expectExitCode(0);
            expect(nonEmptyLinesOf(run.standardOutput)).toContain("Finished jobs: kept for 7d 0h; the oldest finished 3h 0m ago.");
            expect(run.standardOutput).not.toContain("pruning is not keeping up");
        }, CASE_TIMEOUT_MS);

        // Pruning runs hourly, so one late or failed run must not read as
        // fallen behind: the note waits until the oldest finished job is two
        // hours past the retention. Five minutes either side keeps the
        // boundary clear of the time a command takes to start.
        liveTest.each([
            ["five minutes inside", -5, "7d 1h", false],
            ["five minutes past", 5, "7d 2h", true],
        ] as const)("with the oldest finished job %s the two hours past the retention that pruning is allowed, the note that pruning is not keeping up is shown only past them", async (_label, minutesPastTheMargin, shownAge, isNoteShown) =>
        {
            const app = await bootApp({ installTables: true });
            const finishedAt = Clock.now()
                .minus(Duration.ofDays(7))
                .minus(Duration.ofHours(2))
                .minus(Duration.ofMinutes(minutesPastTheMargin));

            await finishThroughDriver(app.driver, envelopeAt(finishedAt, { id: TestJobEnvelopes.idAt(1) }), finishedAt);

            const run = await runCommand(app.composedRoot, ["queue:stats", "--connection=database"]);
            const outputLines = nonEmptyLinesOf(run.standardOutput);

            run.expectExitCode(0);
            expect(outputLines).toContain(`Finished jobs: kept for 7d 0h; the oldest finished ${shownAge} ago.`);
            expect(outputLines.includes(FALLEN_BEHIND_NOTE)).toBe(isNoteShown);
        }, CASE_TIMEOUT_MS);

        // With finished jobs off, their table is neither required nor read,
        // so a connection that dropped it still reports.
        liveTest("with finished jobs not kept it says so, reads no finished jobs table, and lists no prune entry", async () =>
        {
            const app = await bootApp({ installTables: true, queueConfigFile: "queue-finished-jobs-off.ts" });

            await harness.adminExecuteRaw(`drop table ${QueueLiveApp.wholeTableOf(harness, "finished_jobs")}`);

            const run = await runCommand(app.composedRoot, ["queue:stats", "--connection=database"]);

            run.expectExitCode(0);
            expect(nonEmptyLinesOf(run.standardOutput)).toEqual([
                "Queue connection 'database' holds no jobs.",
                "Failed jobs: 0.",
                "Finished jobs: not kept.",
            ]);
            expect(run.standardError).toBe("");
        }, CASE_TIMEOUT_MS);

        liveTest("lists the connection's scheduled jobs and no other connection's: each job, its schedule, its time zone, when the last run a worker queued was due or that its record is unreadable, and the next run", async () =>
        {
            const app = await bootApp({ installTables: true, withScheduleModule: true });
            const pruneEntry = entryFor(app, PRUNE_JOB_NAME);
            const pruneRunDueAt = latestRunOf(pruneEntry, Clock.now());

            await recordScheduledRun(pruneEntry, pruneRunDueAt);
            await recordScheduledRun(entryFor(app, DIGEST_JOB_NAME), "infinity");

            const run = await runCommand(app.composedRoot, ["queue:stats", "--connection=database"]);
            const schedule = tableWithHeaders(run.standardOutput, SCHEDULE_TABLE_HEADERS);

            run.expectExitCode(0);
            // The sync entry and the `reports` connection's own prune entry
            // belong to other connections.
            expect(schedule.rows).toHaveLength(2);
            expect(rowStartingWith(schedule, PRUNE_JOB_SHOWN).slice(1, 4)).toEqual([
                "0 * * * *",
                "UTC",
                pruneRunDueAt.toIso({ precision: "seconds" }),
            ]);
            expect(rowStartingWith(schedule, DIGEST_JOB_SHOWN).slice(1, 4)).toEqual(["0 6 * * *", "Europe/London", "unreadable"]);
            expect(schedule.rows.map((row) => row[4])).toEqual([expect.stringMatching(NEXT_RUN_PATTERN), expect.stringMatching(NEXT_RUN_PATTERN)]);
            // A record that is up to date says no run was missed, and an
            // unreadable one says nothing either way.
            expect(run.standardError).not.toContain(NO_WORKER_RUNNING_SCHEDULE_HEADLINE);
        }, CASE_TIMEOUT_MS);

        liveTest("names each scheduled job whose most recent run no worker queued: one never recorded, and one recorded behind, with the first run it missed and how long ago that was", async () =>
        {
            const app = await bootApp({ installTables: true, withScheduleModule: true });
            const digestEntry = entryFor(app, DIGEST_JOB_NAME);
            const lastQueuedRunDueAt = latestRunOf(digestEntry, Clock.now().minus(Duration.ofDays(3)));
            const firstMissedRunDueAt = digestEntry.occurrences.nextAfter(lastQueuedRunDueAt);

            if (firstMissedRunDueAt === null)
            {
                throw new Error("The digest entry has no run after the one recorded.");
            }

            await recordScheduledRun(digestEntry, lastQueuedRunDueAt);

            const run = await runCommand(app.composedRoot, ["queue:stats", "--connection=database"]);
            const errorLines = nonEmptyLinesOf(run.standardError);
            const headlineIndex = errorLines.indexOf(NO_WORKER_RUNNING_SCHEDULE_HEADLINE);

            run.expectExitCode(0);
            expect(headlineIndex).toBeGreaterThanOrEqual(0);
            expect(errorLines[headlineIndex + 1]).toBe(NEVER_RECORDED_PRUNE_LINE);
            expect(errorLines[headlineIndex + 2]).toMatch(new RegExp(
                "^Hist:HistDigestJob \\(0 6 \\* \\* \\*\\): no run has been queued since the one due at " +
                `${firstMissedRunDueAt.toIso({ precision: "seconds" })}, \\d+d \\d+h ago\\.$`,
                "u"
            ));
            expect(errorLines[headlineIndex + 3]).toContain("restart them after a deploy with `bun voltis queue:restart`");
            expect(rowStartingWith(tableWithHeaders(run.standardOutput, SCHEDULE_TABLE_HEADERS), DIGEST_JOB_SHOWN)[3]).toBe(
                lastQueuedRunDueAt.toIso({ precision: "seconds" })
            );
        }, CASE_TIMEOUT_MS);

        // A sync connection runs a job in the process that queues it, so a
        // schedule there never runs: that is said whichever connection is
        // read.
        liveTest("a scheduled job on a connection no worker can serve is warned of, naming the job, its schedule and its connection", async () =>
        {
            const app = await bootApp({ installTables: true, withScheduleModule: true });

            await recordUpToDate(entryFor(app, PRUNE_JOB_NAME));
            await recordUpToDate(entryFor(app, DIGEST_JOB_NAME));

            const run = await runCommand(app.composedRoot, ["queue:stats", "--connection=database"]);

            run.expectExitCode(0);
            expect(nonEmptyLinesOf(run.standardError)).toEqual([
                UNSERVABLE_ENTRIES_HEADLINE,
                "Hist:HistDigestJob (0 * * * *), on connection 'sync'",
                "Only a database queue connection has workers, so these jobs will never run. Give each a database " +
                    "connection in its options, or make one the default connection.",
            ]);
        }, CASE_TIMEOUT_MS);

        liveTest("under --quiet it writes only the headline of each warning: no table, no count and none of the lines under a headline", async () =>
        {
            const app = await bootApp({ installTables: true, withScheduleModule: true });

            await app.driver.push(envelopeAt(Clock.now().minus(Duration.ofHours(2)), { id: TestJobEnvelopes.idAt(1), queue: "mail" }));

            const run = await runCommand(app.composedRoot, ["queue:stats", "--connection=database", "--quiet"]);

            run.expectExitCode(0);
            expect(run.standardOutput).toBe("");
            expect(nonEmptyLinesOf(run.standardError)).toEqual([
                NO_WORKER_TAKING_JOBS_HEADLINE,
                NO_WORKER_RUNNING_SCHEDULE_HEADLINE,
                UNSERVABLE_ENTRIES_HEADLINE,
            ]);
        }, CASE_TIMEOUT_MS);

        liveTest("under --quiet, with nothing to warn of, it writes nothing at all", async () =>
        {
            const app = await bootApp({ installTables: true });

            await recordUpToDate(entryFor(app, PRUNE_JOB_NAME));

            const run = await runCommand(app.composedRoot, ["queue:stats", "--connection=database", "--quiet"]);

            run.expectExitCode(0);
            expect(run.standardOutput).toBe("");
            expect(run.standardError).toBe("");
        }, CASE_TIMEOUT_MS);

        // A queue name and a job key can hold anything someone editing the
        // jobs table wrote, and a worker id is whatever the process that
        // reserved the row wrote. None of it may move the cursor or recolour
        // the terminal, in a table or in a warning.
        liveTest("every value read from a row reaches the terminal with its control characters removed: queue names, job names and worker ids, in the tables and in the warning naming the queues no worker takes from", async () =>
        {
            const app = await bootApp({ installTables: true });
            const caseStart = Clock.now();
            const hostileQueue = `in\u001b[2Jbox\u009b${EMOJI}`;
            const shownQueue = `in[2Jbox${EMOJI}`;

            await recordUpToDate(entryFor(app, PRUNE_JOB_NAME));
            await app.driver.push(envelopeAt(caseStart.minus(Duration.ofHours(2)), { id: TestJobEnvelopes.idAt(1), queue: hostileQueue }));

            const nothingRunning = await runCommand(app.composedRoot, ["queue:stats", "--connection=database"]);

            nothingRunning.expectExitCode(0);
            expectNoControlCharacters(nothingRunning);
            expect(tableWithHeaders(nothingRunning.standardOutput, QUEUE_TABLE_HEADERS).rows.map((row) => row[0])).toEqual([shownQueue]);
            expect(nothingRunning.standardError).toContain(`1 ready job(s) on '${shownQueue}' have waited up to 2h 0m`);

            await app.driver.push(envelopeAt(caseStart.minus(Duration.ofHours(3)), {
                id: TestJobEnvelopes.idAt(2),
                job: `modules/Hist/Application/Jobs/HistJob.ts#Hist\u001b]0;owned\u0007Job${EMOJI}`,
                queue: hostileQueue,
            }));
            await holdAt(app.driver, TestJobEnvelopes.idAt(2), caseStart.minus(Duration.ofMinutes(1)), {
                workerId: "host\u001b[31m:1234\u0008:abc",
                lease: Duration.ofHours(1),
            });

            const oneRunning = await runCommand(app.composedRoot, ["queue:stats", "--connection=database"]);

            oneRunning.expectExitCode(0);
            expectNoControlCharacters(oneRunning);
            expect(tableWithHeaders(oneRunning.standardOutput, RUNNING_TABLE_HEADERS).rows.map((row) => row.slice(0, 5))).toEqual([
                [TestJobEnvelopes.idAt(2), `Hist]0;ownedJob${EMOJI}`, shownQueue, "1", "host[31m:1234:abc"],
            ]);
        }, CASE_TIMEOUT_MS);
    });

    describe("queue:install-tables", () =>
    {
        liveTest("creates the connection's four tables and names them, and run again creates nothing and names them as already there", async () =>
        {
            const app = await bootApp({ installTables: false });
            const firstRun = await runCommand(app.composedRoot, ["queue:install-tables", "--connection=database"]);
            const tablesAfterFirstRun = await tablesInSchema();
            const secondRun = await runCommand(app.composedRoot, ["queue:install-tables", "--connection=database"]);

            firstRun.expectExitCode(0);
            expect(firstRun.standardOutput).toBe(`Created on queue connection 'database': ${inFileSchema(DATABASE_TABLES)}\n`);
            expect(tablesAfterFirstRun).toEqual(["failed_jobs", "finished_jobs", "job_schedules", "jobs"]);
            secondRun.expectExitCode(0);
            expect(secondRun.standardOutput).toBe(`Already on queue connection 'database': ${inFileSchema(DATABASE_TABLES)}\n`);
        }, CASE_TIMEOUT_MS);

        liveTest("with one table missing it creates that one and names the others as already there, in one run", async () =>
        {
            const app = await bootApp({ installTables: true });

            await harness.adminExecuteRaw(`drop table ${QueueLiveApp.wholeTableOf(harness, "failed_jobs")}`);

            const run = await runCommand(app.composedRoot, ["queue:install-tables", "--connection=database"]);

            run.expectExitCode(0);
            expect(nonEmptyLinesOf(run.standardOutput)).toEqual([
                `Created on queue connection 'database': ${inFileSchema("failed_jobs")}`,
                `Already on queue connection 'database': ${inFileSchema("jobs, finished_jobs, job_schedules")}`,
            ]);
        }, CASE_TIMEOUT_MS);

        liveTest("--connection installs that connection's tables, under the names its configuration gives them, and none of another connection's", async () =>
        {
            const app = await bootApp({ installTables: false });
            const run = await runCommand(app.composedRoot, ["queue:install-tables", "--connection=reports"]);

            run.expectExitCode(0);
            expect(run.standardOutput).toBe(`Created on queue connection 'reports': ${inFileSchema(REPORTS_TABLES)}\n`);
            expect(await tablesInSchema()).toEqual([
                "hist_reports_failed_jobs",
                "hist_reports_finished_jobs",
                "hist_reports_job_schedules",
                "hist_reports_jobs",
            ]);
        }, CASE_TIMEOUT_MS);

        liveTest("--print writes the connection's SQL, exactly as its installer renders it for its names, and creates nothing", async () =>
        {
            const app = await bootApp({ installTables: false });
            const expectedSql = (await app.queues.tableInstallerFor("reports")).schemaSql();
            const run = await runCommand(app.composedRoot, ["queue:install-tables", "--print", "--connection=reports"]);

            run.expectExitCode(0);
            expect(run.standardOutput).toBe(`${expectedSql}\n`);
            expect(run.standardOutput).toContain("create table if not exists \"hist_reports_jobs\"");
            expect(run.standardError).toBe("");
            expect(await tablesInSchema()).toEqual([]);
        }, CASE_TIMEOUT_MS);

        liveTest("--print with no --connection is refused on a sync default as the install is, since a sync connection has no tables to show", async () =>
        {
            const app = await bootApp({ installTables: false });
            const run = await runCommand(app.composedRoot, ["queue:install-tables", "--print"]);

            run.expectExitCode(1);
            expect(run.standardError).toContain(SYNC_REFUSAL);
            expect(run.standardOutput).toBe("");
        }, CASE_TIMEOUT_MS);

        // `create table if not exists` would keep such a table silently, and
        // every later read of it would fail.
        liveTest("a table of the application's own under one of the names is refused, naming the setting to change, and nothing is created or changed", async () =>
        {
            const app = await bootApp({ installTables: false });

            await replaceWithApplicationTable("failed_jobs");

            const run = await runCommand(app.composedRoot, ["queue:install-tables", "--connection=database"]);

            run.expectExitCode(1);
            expect(run.standardError).toContain(
                `QueueTableMismatchError: Queue connection 'database' cannot use '${harness.schemaName}.failed_jobs', which its ` +
                "table name 'failed_jobs' reaches on the search path: it is not in the shape queue connection 'database' " +
                "needs, since it lacks the columns"
            );
            expect(run.standardError).toContain("give queue connection 'database' another table with the setting queue.connections.database.tables.failed,");
            expect(run.standardOutput).toBe("");
            expect(await tablesInSchema()).toEqual(["failed_jobs"]);
            expect(await applicationRowsOf("failed_jobs")).toEqual([{ id: 1, title: "the application's own row" }]);
        }, CASE_TIMEOUT_MS);
    });
});
