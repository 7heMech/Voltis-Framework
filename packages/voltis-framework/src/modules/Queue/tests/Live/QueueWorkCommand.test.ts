import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { hostname, tmpdir } from "node:os";
import { join as joinPath } from "node:path";
import { fileURLToPath } from "node:url";

import type { DatabaseConfigShape } from "@voltis/modules/Database/Config/DatabaseConfig";
import { FrameworkJobQueue } from "@voltis/modules/Queue/FrameworkJobs/FrameworkJobQueue";
import { PruneFinishedJobsJob } from "@voltis/modules/Queue/FrameworkJobs/PruneFinishedJobsJob";
import { QueueValueDomain } from "@voltis/modules/Queue/Internal/QueueValueDomain";
import { QueueManager } from "@voltis/modules/Queue/QueueManager";
import { QueueWorker } from "@voltis/modules/Queue/Worker/QueueWorker";
import type { Application } from "@voltis/modules/System/Application";
import { LiveApp } from "@voltis/modules/Testing/Internal/Database/LiveApp";
import type { LiveAppBase } from "@voltis/modules/Testing/Internal/Database/LiveApp";
import { LiveDatabaseHarness } from "@voltis/modules/Testing/Internal/Database/LiveDatabaseHarness";
import { liveDatabaseTestsEnabled } from "@voltis/modules/Testing/Internal/Database/LiveDatabaseGate";
import { waitUntil } from "@voltis/modules/Testing/Internal/Database/LiveTestSupport";
import type { FixtureOverrides } from "@voltis/modules/Testing/Internal/Fixtures/FixtureComposer";
import { SubprocessApp } from "@voltis/modules/Testing/Internal/Process/SubprocessApp";
import type { SubprocessExit } from "@voltis/modules/Testing/Internal/Process/SubprocessApp";
import { QueueLiveApp } from "@voltis/modules/Testing/Internal/Queue/QueueLiveApp";
import type { WorkerLogLine } from "@voltis/modules/Testing/Internal/Queue/QueueLiveApp";

/**
 * `queue:work` as an operator runs it: a real process of the queue's live
 * fixture, started on the command line, against Postgres. What only a
 * process can show is pinned here: the exit code and the message on the
 * terminal when the command refuses to start, the global slots sealed while
 * jobs run and reopened once the shutdown settles, the worker id and the
 * per-job lines it logs, the queues it serves and in what order, how
 * `--max-jobs` and `--max-seconds` end it, and what `--check` reports.
 * The worker's own loop, its lease thread and its signals are pinned by
 * their own suites.
 *
 * Every case composes `queue-live-app` with this file's `config/queue.ts`
 * (`fixtures/queue-work-command/overrides/`), which adds a database queue
 * connection with tables nobody creates (`missing`) and one on a port
 * nothing listens on (`unreachable`), and keeps no finished jobs, so no
 * prune is scheduled onto the framework's queue while a case counts jobs.
 *
 * Runs only under the open gate (`bun run test:queue:live`); under
 * `test:all` every case skips and the hooks return before any socket.
 */

/** How one spawned command ended, with everything it wrote and how long it ran. */
type CommandRun = {
    readonly exit: SubprocessExit;
    readonly standardOutput: string;
    readonly standardError: string;
    readonly elapsedMs: number;
};

/** An application booted in this process over a composed root, for queueing jobs and reading tables. */
type BootedApp = {
    readonly composedRoot: string;
    readonly application: Application;
    readonly queues: QueueManager;
};

/** The name the composed app's pool connects as, in `pg_stat_activity`. */
const APPLICATION_NAME: string = "voltis-live-queue-work-command";

/** The committed override files this file composes over `queue-live-app`. */
const OVERRIDES: LiveAppBase = {
    fixturesRootPath: fileURLToPath(new URL("../fixtures", import.meta.url)),
    fixtureName: "queue-work-command",
};

/** A port nothing listens on, where a connection is refused at once. */
const UNREACHABLE_PORT: number = 1;

/** The queue connections this file's `config/queue.ts` declares, in the order it declares them. */
const CONFIGURED_CONNECTIONS: string = "sync, database, missing, unreachable";

/** The connections a worker can run on, as a refusal lists them. */
const WORKABLE_CONNECTIONS: string = "database, missing, unreachable";

/**
 * A payload value that looks like a credential, so a case can check that
 * nothing a worker writes repeats a job's payload.
 */
const CONFIDENTIAL_PAYLOAD_VALUE: string = "cmd-payload-confidential-7d1e0c4b9a";

/** How long a whole case may take: several processes boot one after another. */
const CASE_TIMEOUT_MS: number = 90_000;

/** The message the worker logs when it waits out a database outage, which a check must never reach. */
const OUTAGE_MESSAGE_FRAGMENT: string = "takes no jobs until it can";

/** How the line the worker logs when it ends begins; the rest says why. */
const WORKER_STOPPED_PREFIX: string = "The queue worker stopped: ";

const liveTest = test.skipIf(liveDatabaseTestsEnabled() === false);
const harness = new LiveDatabaseHarness({ fileTag: "queue_work_command" });

let noteDirectory: string;

function overrideFile(relativePath: string): { readonly copyFrom: string }
{
    return { copyFrom: LiveApp.overridePath(relativePath, OVERRIDES) };
}

/**
 * The database connections every case composes: `primary`, on the
 * harness's own coordinates, and `unreachable`, on the same coordinates but
 * a port nothing listens on.
 */
function databaseConfig(): DatabaseConfigShape
{
    return {
        default: "primary",
        bootCheck: "off",
        connections: {
            primary: harness.connectionConfigEntry({ applicationName: APPLICATION_NAME }),
            unreachable: harness.connectionConfigEntry({ applicationName: APPLICATION_NAME, port: UNREACHABLE_PORT }),
        },
    };
}

/** Composes the fixture with this file's queue connections, then the case's own overrides. */
async function composeApp(overrides: FixtureOverrides = {}): Promise<string>
{
    return await LiveApp.composeFrom(QueueLiveApp.BASE, databaseConfig(), {
        "config/queue.ts": overrideFile("config/queue.ts"),
        ...overrides,
    });
}

/** Composes and boots the app in this process, creating the `database` connection's tables unless asked not to. */
async function bootApp(options: { readonly installTables: boolean; readonly overrides?: FixtureOverrides }): Promise<BootedApp>
{
    const composedRoot = await composeApp(options.overrides ?? {});
    const application = await LiveApp.boot(composedRoot);
    const queues = await application.container.resolve(QueueManager);

    if (options.installTables)
    {
        await (await queues.tableInstallerFor("database")).install();
    }

    return { composedRoot: composedRoot, application: application, queues: queues };
}

/**
 * Runs one command of the composed app as a real process, with its logs on
 * the console as JSON lines, and waits for it to exit.
 */
async function runCommand(composedRoot: string, commandArguments: readonly string[]): Promise<CommandRun>
{
    const startedAt = performance.now();
    const command = await SubprocessApp.start(composedRoot, {
        arguments: commandArguments,
        env: QueueLiveApp.CONSOLE_LOGGING,
        readiness: { kind: "spawned" },
    });
    const exit = await command.waitForExit(60_000);

    return {
        exit: exit,
        standardOutput: command.standardOutput,
        standardError: command.standardError,
        elapsedMs: performance.now() - startedAt,
    };
}

/** Runs `queue:work` on the `database` connection with the arguments given, until it exits. */
async function runWorker(composedRoot: string, workerArguments: readonly string[]): Promise<CommandRun & { readonly pid: number }>
{
    const startedAt = performance.now();
    const worker = await QueueLiveApp.startWorker(composedRoot, workerArguments);
    const exit = await worker.waitForExit(60_000);

    return {
        exit: exit,
        pid: worker.pid,
        standardOutput: worker.standardOutput,
        standardError: worker.standardError,
        elapsedMs: performance.now() - startedAt,
    };
}

/** The records on the `Queue` channel, in the order they were written to standard output. */
function queueLinesOnStandardOutput(run: { readonly standardOutput: string }): readonly WorkerLogLine[]
{
    return QueueLiveApp.logLinesOf({ standardOutput: run.standardOutput, standardError: "" })
        .filter((record) => record.channel === "Queue");
}

/** The `Job '<name>' finished.` records, in the order the jobs finished. */
function finishedLinesOf(run: { readonly standardOutput: string }): readonly WorkerLogLine[]
{
    return queueLinesOnStandardOutput(run).filter((record) => /^Job '[^']+' finished\.$/u.test(record.message));
}

/** When a record was logged, in epoch milliseconds, read from its own timestamp. */
function timestampOf(record: WorkerLogLine | undefined): number
{
    if (record === undefined)
    {
        throw new Error("The worker never logged the record a case reads the time of.");
    }

    return Date.parse(record.ts);
}

/** Everything a command wrote to both streams, as an operator sees it on the terminal. */
function terminalTextOf(run: CommandRun): string
{
    return `${run.standardOutput}\n${run.standardError}`;
}

/** Whether the process `pid` is still running, asked of the operating system with signal 0. */
function isRunning(pid: number): boolean
{
    try
    {
        process.kill(pid, 0);

        return true;
    }
    catch (signalError)
    {
        if ((signalError as { readonly code?: string }).code === "ESRCH")
        {
            return false;
        }

        throw signalError;
    }
}

/** `text` with every character a regular expression gives a meaning to escaped, so it matches only itself. */
function escapeForPattern(text: string): string
{
    return text.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
}

/** How many rows of the file's schema's `tableName` meet `condition`, read on the harness's own connection. */
async function rowCountOf(tableName: string, condition: string = "true"): Promise<number>
{
    const result = await harness.adminExecute(
        `select count(*)::int as row_count from ${harness.schemaName}.${tableName} where ${condition}`
    );

    return (result.rows[0] as { readonly row_count: number }).row_count;
}

/** The file a case's probe jobs write their notes to, one per case. */
function noteFileFor(caseName: string): string
{
    return joinPath(noteDirectory, `${caseName}.jsonl`);
}

/** Queues one `CmdQueuedAtJob` on the `database` connection, with a confidential value in its payload. */
async function pushQueuedAtJob(
    app: BootedApp,
    noteFile: string,
    behaviour: { readonly failThroughAttempt: number; readonly failWhileFileExists: string | null; readonly maxAttempts?: number }
): Promise<void>
{
    const CmdQueuedAtJob = await QueueLiveApp.jobClass(app.composedRoot, "CmdQueuedAtJob");

    await app.queues.push(CmdQueuedAtJob, {
        noteFile: noteFile,
        failThroughAttempt: behaviour.failThroughAttempt,
        failWhileFileExists: behaviour.failWhileFileExists,
        confidentialValue: CONFIDENTIAL_PAYLOAD_VALUE,
    }, {
        connection: "database",
        ...(behaviour.maxAttempts === undefined ? {} : { maxAttempts: behaviour.maxAttempts }),
    });
}

/** Queues one `NoteJob` on the `database` connection's queue `queueName`, labelled with the queue's name. */
async function pushNoteJobOn(app: BootedApp, queueName: string, noteFile: string): Promise<void>
{
    const NoteJob = await QueueLiveApp.jobClass(app.composedRoot, "NoteJob");

    await app.queues.push(NoteJob, { noteFile: noteFile, label: queueName }, { connection: "database", queue: queueName });
}

/** Queues the framework's prune job on the framework's own queue, the only job that can stand there. */
async function pushFrameworkJob(app: BootedApp): Promise<void>
{
    const frameworkJobQueue = await app.application.container.resolve(FrameworkJobQueue);

    await frameworkJobQueue.push(PruneFinishedJobsJob, null, { connection: "database" });
}

/** Fails the case, showing what the process wrote, unless it exited with `exitCode` of its own accord. */
function expectExitCode(run: CommandRun, exitCode: number): void
{
    if (run.exit.exitCode !== exitCode || run.exit.signalCode !== null)
    {
        throw new Error(
            `Expected exit code ${exitCode}, got ${Bun.inspect(run.exit)}.\n` +
            `stdout:\n${run.standardOutput.slice(-3_000)}\nstderr:\n${run.standardError.slice(-3_000)}`
        );
    }
}

beforeAll(async () =>
{
    if (liveDatabaseTestsEnabled() === false)
    {
        return;
    }

    await harness.start();
    noteDirectory = await mkdtemp(joinPath(tmpdir(), "voltis-queue-work-command-notes-"));
});

afterAll(async () =>
{
    await harness.stop();

    if (noteDirectory !== undefined)
    {
        await rm(noteDirectory, { recursive: true, force: true });
    }
});

describe("QueueWorkCommand", () =>
{
    // Registered first, so a worker serving from a composed root is killed
    // before LiveApp's teardown removes the root.
    SubprocessApp.installTeardown();
    LiveApp.installTeardown();

    beforeEach(async () =>
    {
        if (liveDatabaseTestsEnabled() === false)
        {
            return;
        }

        await harness.resetFileSchemas();
    });

    describe("refusing to start", () =>
    {
        liveTest("on a sync connection it exits 1, saying the connection has no worker and naming QUEUE_CONNECTION and the connections that do", async () =>
        {
            const app = await bootApp({ installTables: true });
            const run = await runCommand(app.composedRoot, ["queue:work", "--connection=sync"]);

            expectExitCode(run, 1);
            expect(run.standardError).toContain(
                "QueueDriverNotWorkableError: Queue connection 'sync' runs its jobs inside the process that queues " +
                "them, so it has no worker, tables or job history."
            );
            expect(run.standardError).toContain(
                `Use one of: ${WORKABLE_CONNECTIONS}, by setting QUEUE_CONNECTION or passing --connection.`
            );
            expect(run.standardOutput).not.toContain(QueueLiveApp.WORKER_READY_LINE);
        }, CASE_TIMEOUT_MS);

        liveTest("with no --connection it works the default connection, so an app whose default is sync is refused the same way", async () =>
        {
            const app = await bootApp({ installTables: true });
            const run = await runCommand(app.composedRoot, ["queue:work"]);

            expectExitCode(run, 1);
            expect(run.standardError).toContain(
                "QueueDriverNotWorkableError: Queue connection 'sync' runs its jobs inside the process that queues them"
            );
            expect(run.standardError).toContain("by setting QUEUE_CONNECTION or passing --connection.");
        }, CASE_TIMEOUT_MS);

        liveTest("with its tables missing it exits 1 at once, naming the tables and queue:install-tables for its connection, rather than waiting for them", async () =>
        {
            const app = await bootApp({ installTables: false });
            const run = await runCommand(app.composedRoot, ["queue:work", "--connection=database"]);

            expectExitCode(run, 1);
            // Finished jobs are not kept, so their table is not required.
            expect(run.standardError).toContain(
                "QueueTablesMissingError: Queue connection 'database' is missing one or more of its tables: jobs, " +
                "failed_jobs, job_schedules."
            );
            expect(run.standardError).toContain("Create them with 'queue:install-tables --connection=database'");
            expect(terminalTextOf(run)).not.toContain(OUTAGE_MESSAGE_FRAGMENT);
            expect(run.standardOutput).not.toContain(QueueLiveApp.WORKER_READY_LINE);
        }, CASE_TIMEOUT_MS);

        liveTest("with a table of the application's own under the queue's name it exits 1, naming the setting to change, and leaves the table as it was", async () =>
        {
            const app = await bootApp({ installTables: false });

            await harness.adminExecuteRaw(`
                create table ${harness.schemaName}.jobs (id bigint primary key, title text not null);
                insert into ${harness.schemaName}.jobs (id, title) values (1, 'the application''s own row');
            `);

            const run = await runCommand(app.composedRoot, ["queue:work", "--connection=database"]);

            expectExitCode(run, 1);
            expect(run.standardError).toContain(
                "QueueTableMismatchError: Queue connection 'database' cannot use the table 'jobs': it exists, but " +
                "lacks the columns"
            );
            expect(run.standardError).toContain("Give the queue another table with the setting queue.connections.database.tables.jobs.");
            expect(terminalTextOf(run)).not.toContain(OUTAGE_MESSAGE_FRAGMENT);

            const ownRows = await harness.adminExecute(`select id::int as id, title from ${harness.schemaName}.jobs`);

            expect(ownRows.rows).toEqual([{ id: 1, title: "the application's own row" }]);
        }, CASE_TIMEOUT_MS);
    });

    describe("refusing a bad option", () =>
    {
        liveTest("--queue=voltis exits 2, saying the framework keeps that queue for its own jobs, before any job is taken", async () =>
        {
            const app = await bootApp({ installTables: true });
            const noteFile = noteFileFor("queue-voltis");

            await pushNoteJobOn(app, "default", noteFile);

            const run = await runCommand(app.composedRoot, ["queue:work", "--connection=database", "--queue=voltis"]);

            expectExitCode(run, 2);
            expect(run.standardError).toContain(
                "--queue takes queue names separated by commas, and 'voltis' must be a non-empty name"
            );
            expect(run.standardError).toContain("and not 'voltis', the queue the framework keeps for its own jobs.");
            expect(run.standardOutput).not.toContain(QueueLiveApp.WORKER_READY_LINE);
            expect(QueueLiveApp.notesIn(noteFile)).toEqual([]);
            expect(await rowCountOf("jobs", "attempts = 0 and reserved_by is null")).toBe(1);
        }, CASE_TIMEOUT_MS);

        liveTest("a bad --max-jobs, --max-seconds or --queue list exits 2 with the parser's message, whichever option it is", async () =>
        {
            const app = await bootApp({ installTables: true });
            const refusals: readonly (readonly [string, string])[] = [
                ["--max-jobs=0", "--max-jobs must be a whole number of at least 1, got '0'."],
                ["--max-seconds=1.5", "--max-seconds must be a whole number of at least 1, got '1.5'."],
                ["--max-seconds=2147484", "--max-seconds can be at most 2147483 (about 24 days), the longest a timer can arm, got 2147484."],
                ["--queue=high,high", "--queue names 'high' more than once: 'high,high'."],
            ];

            for (const [option, message] of refusals)
            {
                const run = await runCommand(app.composedRoot, ["queue:work", "--connection=database", option]);

                expectExitCode(run, 2);
                expect(run.standardError).toContain(message);
                expect(run.standardOutput).not.toContain(QueueLiveApp.WORKER_READY_LINE);
            }
        }, CASE_TIMEOUT_MS);
    });

    describe("while it runs", () =>
    {
        liveTest("every global slot is sealed before its first job, so a job rebinding a facade meets SlotSealedError, and the shutdown that follows reopens them", async () =>
        {
            const app = await bootApp({
                installTables: true,
                overrides: { "main.ts": overrideFile("main-reporting-slot-seal.ts") },
            });
            const noteFile = noteFileFor("sealed-slots");
            const CmdRebindFacadeJob = await QueueLiveApp.jobClass(app.composedRoot, "CmdRebindFacadeJob");

            await app.queues.push(CmdRebindFacadeJob, { noteFile: noteFile }, { connection: "database" });

            const run = await runWorker(app.composedRoot, ["--max-jobs=1"]);

            expectExitCode(run, 0);

            const notes = QueueLiveApp.notesIn(noteFile);

            expect(notes).toHaveLength(1);
            expect(notes[0]?.pid).toBe(run.pid);
            expect(notes[0]?.["sealed"]).toBe(true);
            // Two singleton slots of two modules and a request-scoped slot:
            // the seal is one flag every slot of either kind reads.
            expect(notes[0]?.["writes"]).toEqual([
                {
                    label: "Queue.bind",
                    outcome: "refused",
                    error: "SlotSealedError",
                    attemptedAction: "bind",
                    slotKind: "GlobalServiceSlot",
                    serviceLabel: "Queue.* / queue() / QueueManager",
                },
                {
                    label: "Hash.bind",
                    outcome: "refused",
                    error: "SlotSealedError",
                    attemptedAction: "bind",
                    slotKind: "GlobalServiceSlot",
                    serviceLabel: "Hash.* / HashManager",
                },
                {
                    label: "request-scoped reset",
                    outcome: "refused",
                    error: "SlotSealedError",
                    attemptedAction: "reset",
                    slotKind: "RequestScopedServiceSlot",
                    serviceLabel: "CmdVisit.*",
                },
            ]);
            // Printed by the entry once runFromCommandLine() has returned,
            // which is after the shutdown that follows the command settled.
            expect(run.standardOutput).toContain(JSON.stringify({ slotsAfterShutdown: { sealed: false } }));
        }, CASE_TIMEOUT_MS);

        liveTest("its worker id is host:pid:random, with this process's pid, and every Queue line naming a worker names that one", async () =>
        {
            const app = await bootApp({ installTables: true });
            const noteFile = noteFileFor("worker-id");

            await pushNoteJobOn(app, "default", noteFile);

            const run = await runWorker(app.composedRoot, ["--max-jobs=1"]);

            expectExitCode(run, 0);

            const workerIds = new Set(QueueLiveApp.logLinesOf(run)
                .filter((record) => record.channel === "Queue" && typeof record.context["worker"] === "string")
                .map((record) => record.context["worker"]));
            const readyLine = QueueLiveApp.logLinesOf(run).find((record) => record.message === QueueLiveApp.WORKER_READY_LINE);

            expect(workerIds.size).toBe(1);
            expect(readyLine?.context["worker"]).toMatch(
                new RegExp(`^${escapeForPattern(hostname())}:${run.pid}:[0-9a-f]{12}$`, "u")
            );
            expect([...workerIds][0]).toBe(readyLine?.context["worker"]);
            // The job's own lines carry it too, so a job is traced to the worker that ran it.
            expect(finishedLinesOf(run)[0]?.context["worker"]).toBe(readyLine?.context["worker"]);
        }, CASE_TIMEOUT_MS);

        liveTest("each job logs a started line at debug and a finished line at info, with its name, id, attempt and waitMs, the finished one with its duration, and never its payload", async () =>
        {
            const app = await bootApp({ installTables: true });
            const noteFile = noteFileFor("job-lines");

            await pushQueuedAtJob(app, noteFile, { failThroughAttempt: 0, failWhileFileExists: null });

            const run = await runWorker(app.composedRoot, ["--max-jobs=1"]);

            expectExitCode(run, 0);

            const jobId = QueueLiveApp.notesIn(noteFile)[0]?.["jobId"];
            const queueLines = queueLinesOnStandardOutput(run);
            const startedIndex = queueLines.findIndex((record) => record.message === "Job 'CmdQueuedAtJob' started.");
            const finishedIndex = queueLines.findIndex((record) => record.message === "Job 'CmdQueuedAtJob' finished.");
            const started = queueLines[startedIndex];
            const finished = queueLines[finishedIndex];

            expect(typeof jobId).toBe("string");
            expect(startedIndex).toBeGreaterThanOrEqual(0);
            expect(finishedIndex).toBeGreaterThan(startedIndex);
            expect(started?.level).toBe("debug");
            expect(finished?.level).toBe("info");
            expect(Object.keys(started?.context ?? {}).sort()).toEqual(["attempt", "job", "jobId", "queue", "waitMs", "worker"]);
            expect(Object.keys(finished?.context ?? {}).sort()).toEqual(["attempt", "durationMs", "job", "jobId", "queue", "waitMs", "worker"]);
            expect(started?.context).toMatchObject({ job: "CmdQueuedAtJob", jobId: jobId, queue: "default", attempt: 1 });
            expect(finished?.context).toMatchObject({ job: "CmdQueuedAtJob", jobId: jobId, queue: "default", attempt: 1 });
            expect(finished?.context["waitMs"]).toBe(started?.context["waitMs"]);
            expect(Number.isSafeInteger(started?.context["waitMs"])).toBe(true);
            expect(started?.context["waitMs"] as number).toBeGreaterThanOrEqual(0);
            expect(Number.isFinite(finished?.context["durationMs"])).toBe(true);
            expect(finished?.context["durationMs"] as number).toBeGreaterThanOrEqual(0);

            for (const payloadText of [CONFIDENTIAL_PAYLOAD_VALUE, "confidentialValue", noteFile])
            {
                expect(terminalTextOf(run)).not.toContain(payloadText);
            }
        }, CASE_TIMEOUT_MS);

        liveTest("a job failing twice then finishing logs the same waitMs on every attempt, and its context's queuedAt is the same on every attempt", async () =>
        {
            const app = await bootApp({ installTables: true });
            const noteFile = noteFileFor("same-wait");
            const pushedFromMs = Date.now();

            await pushQueuedAtJob(app, noteFile, { failThroughAttempt: 2, failWhileFileExists: null });

            const pushedByMs = Date.now();
            const run = await runWorker(app.composedRoot, ["--max-jobs=3"]);

            expectExitCode(run, 0);

            const notes = QueueLiveApp.notesIn(noteFile);
            const jobLines = queueLinesOnStandardOutput(run).filter((record) => record.context["job"] === "CmdQueuedAtJob");
            const startedLines = jobLines.filter((record) => record.message === "Job 'CmdQueuedAtJob' started.");
            const retryLines = jobLines.filter((record) => record.message === "Job 'CmdQueuedAtJob' goes back on its queue to be retried.");
            const finishedLines = jobLines.filter((record) => record.message === "Job 'CmdQueuedAtJob' finished.");
            const firstWaitMs = startedLines[0]?.context["waitMs"];

            expect(notes.map((note) => note["attempt"])).toEqual([1, 2, 3]);
            expect(startedLines.map((record) => record.context["attempt"])).toEqual([1, 2, 3]);
            expect(retryLines.map((record) => record.context["attempt"])).toEqual([1, 2]);
            expect(finishedLines.map((record) => record.context["attempt"])).toEqual([3]);
            // The wait is the job's first pickup, measured once: a retry
            // waits only the 50 ms backoff, which would show if each
            // attempt measured its own.
            expect(typeof firstWaitMs).toBe("number");
            expect(jobLines.map((record) => record.context["waitMs"])).toEqual(jobLines.map(() => firstWaitMs));

            const queuedAtValues = new Set(notes.map((note) => note["queuedAtMs"]));
            const queuedAtMs = notes[0]?.["queuedAtMs"] as number;

            expect(queuedAtValues.size).toBe(1);
            expect(queuedAtMs).toBeGreaterThanOrEqual(pushedFromMs);
            expect(queuedAtMs).toBeLessThanOrEqual(pushedByMs);
            expect(terminalTextOf(run)).not.toContain(CONFIDENTIAL_PAYLOAD_VALUE);
        }, CASE_TIMEOUT_MS);

        liveTest("a failed job put back with queue:retry keeps its queuedAt, though it starts again from its first attempt", async () =>
        {
            const app = await bootApp({ installTables: true });
            const noteFile = noteFileFor("retried-queued-at");
            const failFlagFile = joinPath(noteDirectory, "retried-queued-at.fail");

            await writeFile(failFlagFile, "fail while this file exists", "utf-8");
            await pushQueuedAtJob(app, noteFile, { failThroughAttempt: 0, failWhileFileExists: failFlagFile, maxAttempts: 1 });

            expectExitCode(await runWorker(app.composedRoot, ["--max-jobs=1"]), 0);
            expect(await rowCountOf("failed_jobs")).toBe(1);

            await rm(failFlagFile);

            const jobId = QueueLiveApp.notesIn(noteFile)[0]?.["jobId"] as string;
            const retry = await runCommand(app.composedRoot, ["queue:retry", jobId, "--connection=database"]);

            expectExitCode(retry, 0);
            expect(await rowCountOf("failed_jobs")).toBe(0);
            expectExitCode(await runWorker(app.composedRoot, ["--max-jobs=1"]), 0);

            const notes = QueueLiveApp.notesIn(noteFile);

            expect(existsSync(failFlagFile)).toBe(false);
            expect(notes.map((note) => note["jobId"])).toEqual([jobId, jobId]);
            expect(notes.map((note) => note["attempt"])).toEqual([1, 1]);
            expect(notes[1]?.["queuedAtMs"]).toBe(notes[0]?.["queuedAtMs"]);
            expect(await rowCountOf("jobs")).toBe(0);
        }, CASE_TIMEOUT_MS);
    });

    describe("its console", () =>
    {
        liveTest("a foreground worker writes the whole boot narrative to its console, debug lines included, where a one-shot command of the same app is floored at warn", async () =>
        {
            const app = await bootApp({ installTables: true });
            const run = await runWorker(app.composedRoot, ["--max-jobs=1", "--max-seconds=1"]);

            expectExitCode(run, 0);
            expect(QueueLiveApp.logLinesOf(run)).toContainEqual(expect.objectContaining({
                level: "debug",
                channel: "Kernel",
                message: "Compiling dependency map...",
            }));
            expect(QueueLiveApp.logLinesOf(run)).toContainEqual(expect.objectContaining({
                level: "info",
                channel: "Application",
                message: "Configuration loaded successfully.",
            }));

            // The same app's one-shot queue command boots with its console
            // floored at warn, so none of that narrative reaches it.
            const oneShot = await runCommand(app.composedRoot, ["queue:failed", "--connection=database"]);

            expectExitCode(oneShot, 0);
            expect(QueueLiveApp.logLinesOf(oneShot).filter((record) => record.level === "debug" || record.level === "info")).toEqual([]);
        }, CASE_TIMEOUT_MS);

        liveTest("a detached worker, as queue:start runs one, writes no log line to its console, and its file transport keeps the whole record", async () =>
        {
            const app = await bootApp({
                installTables: true,
                overrides: { "config/logging.ts": overrideFile("config/logging-console-and-file.ts") },
            });
            const noteFile = noteFileFor("detached");

            await pushNoteJobOn(app, "default", noteFile);

            const run = await runCommand(app.composedRoot, [
                "queue:work",
                "--detached",
                "--no-ansi",
                "--connection=database",
                "--max-jobs=1",
            ]);

            expectExitCode(run, 0);
            expect(QueueLiveApp.notesIn(noteFile).map((note) => note["label"])).toEqual(["default"]);
            expect(QueueLiveApp.logLinesOf(run)).toEqual([]);
            // The first phase of the boot logger is silenced too.
            expect(run.standardOutput).not.toContain("Initialising application...");

            const fileRecords = QueueLiveApp.logLinesOf({
                standardOutput: await readFile(joinPath(app.composedRoot, "storage/logs/worker.log"), "utf-8"),
                standardError: "",
            });

            expect(fileRecords).toContainEqual(expect.objectContaining({ level: "debug", message: "Compiling dependency map..." }));
            expect(fileRecords).toContainEqual(expect.objectContaining({ channel: "Queue", message: QueueLiveApp.WORKER_READY_LINE }));
            expect(fileRecords).toContainEqual(expect.objectContaining({ channel: "Queue", message: "Job 'NoteJob' finished." }));
        }, CASE_TIMEOUT_MS);

        liveTest("a detached worker whose only transport is the console is refused at boot with exit 1, since it would log nowhere", async () =>
        {
            const app = await bootApp({ installTables: true });
            const noteFile = noteFileFor("detached-without-sink");

            await pushNoteJobOn(app, "default", noteFile);

            const run = await runCommand(app.composedRoot, ["queue:work", "--detached", "--connection=database", "--max-jobs=1"]);

            expectExitCode(run, 1);
            expect(run.standardError).toContain("Detached mode would leave this app with no log sink");
            expect(run.standardError).toContain("a queue worker with 'bun voltis queue:work'");
            expect(QueueLiveApp.notesIn(noteFile)).toEqual([]);
            expect(await rowCountOf("jobs", "attempts = 0 and reserved_by is null")).toBe(1);
        }, CASE_TIMEOUT_MS);
    });

    describe("which queues it serves", () =>
    {
        liveTest("a plain queue:work serves every queue, the framework's own included, taking the oldest job first whatever its queue", async () =>
        {
            const app = await bootApp({ installTables: true });
            const noteFile = noteFileFor("every-queue");

            await pushNoteJobOn(app, "alpha", noteFile);
            await pushFrameworkJob(app);
            await pushNoteJobOn(app, "beta", noteFile);

            const run = await runWorker(app.composedRoot, ["--max-jobs=3"]);

            expectExitCode(run, 0);
            expect(finishedLinesOf(run).map((record) => [record.context["job"], record.context["queue"]])).toEqual([
                ["NoteJob", "alpha"],
                ["PruneFinishedJobsJob", QueueValueDomain.INTERNAL_QUEUE_NAME],
                ["NoteJob", "beta"],
            ]);
            expect(QueueLiveApp.logLinesOf(run).find((record) => record.message === QueueLiveApp.WORKER_READY_LINE)?.context["queues"])
                .toBe("every queue");
            expect(await rowCountOf("jobs")).toBe(0);
        }, CASE_TIMEOUT_MS);

        liveTest("--queue=alpha,beta serves the framework's queue first, then alpha, then beta, and never a queue it was not given", async () =>
        {
            const app = await bootApp({ installTables: true });
            const noteFile = noteFileFor("named-queues");

            // Queued newest-first by priority, so age alone would run them in the opposite order.
            await pushNoteJobOn(app, "gamma", noteFile);
            await pushNoteJobOn(app, "beta", noteFile);
            await pushNoteJobOn(app, "alpha", noteFile);
            await pushFrameworkJob(app);

            const run = await runWorker(app.composedRoot, ["--queue=alpha,beta", "--max-seconds=3"]);

            expectExitCode(run, 0);
            expect(finishedLinesOf(run).map((record) => [record.context["job"], record.context["queue"]])).toEqual([
                ["PruneFinishedJobsJob", QueueValueDomain.INTERNAL_QUEUE_NAME],
                ["NoteJob", "alpha"],
                ["NoteJob", "beta"],
            ]);
            expect(QueueLiveApp.logLinesOf(run).find((record) => record.message === QueueLiveApp.WORKER_READY_LINE)?.context["queues"])
                .toBe("alpha, beta");
            // Ready all along, and still never reserved.
            expect(await rowCountOf("jobs", "queue = 'gamma' and attempts = 0 and reserved_by is null")).toBe(1);
            expect(QueueLiveApp.notesIn(noteFile).map((note) => note["label"])).toEqual(["alpha", "beta"]);
        }, CASE_TIMEOUT_MS);
    });

    describe("recycling", () =>
    {
        liveTest("--max-jobs=2 takes two jobs of three and exits 0, leaving the third for the next worker", async () =>
        {
            const app = await bootApp({ installTables: true });
            const noteFile = noteFileFor("max-jobs");

            for (const label of ["one", "two", "three"])
            {
                await pushNoteJobOn(app, label, noteFile);
            }

            const run = await runWorker(app.composedRoot, ["--max-jobs=2"]);

            expectExitCode(run, 0);
            expect(QueueLiveApp.notesIn(noteFile).map((note) => note["label"])).toEqual(["one", "two"]);
            expect(await rowCountOf("jobs", "queue = 'three' and attempts = 0")).toBe(1);
            expect(QueueLiveApp.logLinesOf(run).find((record) => record.message.startsWith(WORKER_STOPPED_PREFIX))?.context)
                .toMatchObject({ connection: "database", reason: "max-jobs", jobsTaken: 2 });
        }, CASE_TIMEOUT_MS);

        liveTest("--max-seconds=2 ends an idle worker with exit 0 once its two seconds are up", async () =>
        {
            const app = await bootApp({ installTables: true });
            const maxSeconds = 2;
            const run = await runWorker(app.composedRoot, [`--max-seconds=${maxSeconds}`]);

            expectExitCode(run, 0);

            const readyLine = QueueLiveApp.logLinesOf(run).find((record) => record.message === QueueLiveApp.WORKER_READY_LINE);
            const stoppedLine = QueueLiveApp.logLinesOf(run).find((record) => record.message.startsWith(WORKER_STOPPED_PREFIX));

            expect(stoppedLine?.context).toMatchObject({ connection: "database", reason: "max-runtime" });
            // The limit counts from the worker's start, which comes after the
            // process was spawned and before it said it was taking jobs: the
            // process ran at least that long, and the worker stopped within a
            // second of the limit once it was taking jobs.
            expect(run.elapsedMs).toBeGreaterThanOrEqual(maxSeconds * 1000);
            expect(timestampOf(stoppedLine) - timestampOf(readyLine)).toBeLessThan(maxSeconds * 1000 + 1_000);
        }, CASE_TIMEOUT_MS);
    });

    describe("--check", () =>
    {
        liveTest("on a ready connection it exits 0, saying the worker could start, and takes no job", async () =>
        {
            const app = await bootApp({ installTables: true });
            const noteFile = noteFileFor("check-ready");

            await pushNoteJobOn(app, "default", noteFile);

            const run = await runCommand(app.composedRoot, ["queue:work", "--check", "--connection=database"]);

            expectExitCode(run, 0);
            expect(run.standardOutput).toContain(
                "A queue worker can start on the 'database' connection: its tables are ready and its lease thread " +
                "reached the database."
            );
            expect(run.standardOutput).not.toContain(QueueLiveApp.WORKER_READY_LINE);
            expect(QueueLiveApp.notesIn(noteFile)).toEqual([]);
            expect(await rowCountOf("jobs", "attempts = 0 and reserved_by is null")).toBe(1);
        }, CASE_TIMEOUT_MS);

        liveTest("an unknown connection exits 1, naming every configured connection", async () =>
        {
            const app = await bootApp({ installTables: true });
            const run = await runCommand(app.composedRoot, ["queue:work", "--check", "--connection=nosuch"]);

            expectExitCode(run, 1);
            expect(run.standardError).toContain(
                "UnknownQueueConnectionError: No queue connection named 'nosuch' is configured. Configured " +
                `connections: ${CONFIGURED_CONNECTIONS}.`
            );
        }, CASE_TIMEOUT_MS);

        liveTest("a sync connection exits 1, naming QUEUE_CONNECTION", async () =>
        {
            const app = await bootApp({ installTables: true });
            const run = await runCommand(app.composedRoot, ["queue:work", "--check", "--connection=sync"]);

            expectExitCode(run, 1);
            expect(run.standardError).toContain(
                "QueueDriverNotWorkableError: Queue connection 'sync' runs its jobs inside the process that queues them"
            );
            expect(run.standardError).toContain("by setting QUEUE_CONNECTION or passing --connection.");
        }, CASE_TIMEOUT_MS);

        liveTest("a connection whose tables are missing exits 1, naming queue:install-tables for that connection", async () =>
        {
            const app = await bootApp({ installTables: true });
            const run = await runCommand(app.composedRoot, ["queue:work", "--check", "--connection=missing"]);

            expectExitCode(run, 1);
            expect(run.standardError).toContain(
                "QueueTablesMissingError: Queue connection 'missing' is missing one or more of its tables: cmd_missing_jobs, " +
                "cmd_missing_failed_jobs, cmd_missing_job_schedules."
            );
            expect(run.standardError).toContain("Create them with 'queue:install-tables --connection=missing'");
        }, CASE_TIMEOUT_MS);

        liveTest("a database it cannot reach fails the check at once, where a worker on it waits out the outage", async () =>
        {
            const app = await bootApp({ installTables: true });
            const ready = await runCommand(app.composedRoot, ["queue:work", "--check", "--connection=database"]);
            const unreachable = await runCommand(app.composedRoot, ["queue:work", "--check", "--connection=unreachable"]);

            expectExitCode(ready, 0);
            expectExitCode(unreachable, 1);
            // The address is shown with its password redacted. What follows
            // it differs by platform: Linux adds the socket's own error.
            expect(unreachable.standardError).toContain(
                "QueueStoreUnreachableError: The check of queue connection 'unreachable' could not reach database " +
                "connection 'unreachable', where it keeps its jobs, so it could not check the connection's tables: " +
                `Could not establish a database connection to postgres://` +
                `${LiveDatabaseHarness.USERNAME}:***@${LiveDatabaseHarness.HOST}:${UNREACHABLE_PORT}/${LiveDatabaseHarness.DATABASE_NAME}`
            );
            expect(unreachable.standardError).toContain("A worker started on this connection now would not fail");
            expect(terminalTextOf(unreachable)).not.toContain(OUTAGE_MESSAGE_FRAGMENT);
            // A check that waited out even one backoff would take at least
            // that much longer than a check that passed, which also starts
            // a lease thread.
            expect(unreachable.elapsedMs).toBeLessThan(ready.elapsedMs + QueueWorker.OUTAGE_BACKOFF_FROM_MS);

            // A worker on the same connection waits instead, and is still
            // running once it has said so.
            const waitingWorker = await SubprocessApp.start(app.composedRoot, {
                arguments: ["queue:work", "--connection=unreachable"],
                env: QueueLiveApp.CONSOLE_LOGGING,
                readiness: { kind: "spawned" },
            });

            await waitUntil(
                () => waitingWorker.standardError.includes(OUTAGE_MESSAGE_FRAGMENT),
                "the worker on the unreachable connection says it takes no jobs until it can reach the database",
                15_000
            );
            expect(isRunning(waitingWorker.pid)).toBe(true);
        }, CASE_TIMEOUT_MS);

        liveTest("an entry that never hands the lease thread over exits 1, naming the lease thread and why its boot was refused", async () =>
        {
            const app = await bootApp({
                installTables: true,
                overrides: { "main.ts": overrideFile("main-without-hand-over.ts") },
            });
            const run = await runCommand(app.composedRoot, ["queue:work", "--check", "--connection=database"]);

            expectExitCode(run, 1);
            expect(run.standardError).toContain(
                "LeaseThreadStartError: The worker for queue connection 'database' could not start the thread that " +
                "keeps its jobs' leases, so it takes no job:"
            );
            expect(run.standardError).toContain("A queue worker's lease thread tried to boot the application, and was refused.");
            expect(run.standardOutput).not.toContain("A queue worker can start");
        }, CASE_TIMEOUT_MS);

        liveTest("a bad option is still refused with exit 2, before anything is checked", async () =>
        {
            const app = await bootApp({ installTables: true });

            for (const [option, message] of [
                ["--max-jobs=0", "--max-jobs must be a whole number of at least 1, got '0'."],
                ["--queue=voltis", "and not 'voltis', the queue the framework keeps for its own jobs."],
            ] as const)
            {
                const run = await runCommand(app.composedRoot, ["queue:work", "--check", "--connection=database", option]);

                expectExitCode(run, 2);
                expect(run.standardError).toContain(message);
                expect(run.standardOutput).not.toContain("A queue worker can start");
            }
        }, CASE_TIMEOUT_MS);
    });
});
