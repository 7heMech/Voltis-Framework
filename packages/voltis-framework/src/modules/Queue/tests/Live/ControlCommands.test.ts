import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname as dirnamePath, join as joinPath } from "node:path";
import { fileURLToPath } from "node:url";

import { QueueStartCheck } from "@voltis/modules/Console/QueueControl/QueueStartCheck";
import { WorkerSlotState } from "@voltis/modules/Queue/Enums/WorkerSlotState";
import { QueueValueDomain } from "@voltis/modules/Queue/Internal/QueueValueDomain";
import { QueueManager } from "@voltis/modules/Queue/QueueManager";
import { QueueCaptureLog } from "@voltis/modules/Queue/Supervisor/QueueCaptureLog";
import { QueuePidFile } from "@voltis/modules/Queue/Supervisor/QueuePidFile";
import { QueueStatusFile } from "@voltis/modules/Queue/Supervisor/QueueStatusFile";
import type { QueueStatusSnapshot } from "@voltis/modules/Queue/Supervisor/Types/QueueStatusSnapshot";
import { LiveApp } from "@voltis/modules/Testing/Internal/Database/LiveApp";
import type { LiveAppBase } from "@voltis/modules/Testing/Internal/Database/LiveApp";
import { LiveDatabaseHarness } from "@voltis/modules/Testing/Internal/Database/LiveDatabaseHarness";
import { liveDatabaseTestsEnabled } from "@voltis/modules/Testing/Internal/Database/LiveDatabaseGate";
import { waitForValue, waitUntil } from "@voltis/modules/Testing/Internal/Database/LiveTestSupport";
import type { FixtureOverrides } from "@voltis/modules/Testing/Internal/Fixtures/FixtureComposer";
import { RunningProcesses } from "@voltis/modules/Testing/Internal/Process/RunningProcesses";
import { SubprocessApp } from "@voltis/modules/Testing/Internal/Process/SubprocessApp";
import type { SubprocessRun } from "@voltis/modules/Testing/Internal/Process/SubprocessRun";
import { DetachedQueueReaper } from "@voltis/modules/Testing/Internal/Queue/DetachedQueueReaper";
import { QueueInstanceFiles } from "@voltis/modules/Testing/Internal/Queue/QueueInstanceFiles";
import { QueueLiveApp } from "@voltis/modules/Testing/Internal/Queue/QueueLiveApp";
import { TestQueueSnapshots } from "@voltis/modules/Testing/Internal/Queue/TestQueueSnapshots";

/**
 * The queue's detached control commands as an operator runs them: real
 * `queue:start`, `queue:stop`, `queue:status` and `queue:restart`
 * processes of the queue's live fixture, with real supervisors and
 * workers on Postgres. What only real processes and the files they share
 * can show is pinned here: what each command refuses before it spawns or
 * stops anything, a stop that lets a running job finish, how
 * `queue:status` renders a status file another process wrote, what every
 * command does with a status file it cannot read, one naming another
 * supervisor, a supervisor whose lock is missing, and a directory where a
 * file should be, and the
 * check `queue:restart` runs before it stops the running workers, so a
 * restart that cannot start new workers leaves the running ones taking
 * jobs. The supervisor's own restarts, recycling, orphaned workers and
 * signals are pinned by its own suite.
 *
 * Every case composes `queue-live-app` with this file's
 * `fixtures/queue-control-commands/overrides/`: `database` as the default
 * queue connection, a `missing` connection whose tables nobody creates,
 * a drain of 10 seconds, and a file transport for the detached workers,
 * which are refused at boot when their console is their only transport.
 * Some cases write the instance files by hand instead of starting a
 * supervisor, with a `sleep` process standing in for a live supervisor or
 * worker, so a command meets exactly the state the case describes.
 *
 * Runs only under the open gate (`bun run test:queue:live`); under
 * `test:all` every case skips and the hooks return before any socket.
 */

/** An app booted in this process over a composed root, with its queue's tables installed. */
type BootedApp = {
    readonly composedRoot: string;
    readonly queues: QueueManager;
};

/** Which of a root's queue instance files exist. */
type InstanceFilePresence = {
    readonly lock: boolean;
    readonly status: boolean;
    readonly captureLog: boolean;
};

/** The exact contents of a root's lock and status files, or `null` for one that does not exist. */
type InstanceFileContents = {
    readonly lock: string | null;
    readonly status: string | null;
};

/** One `queue:restart` whose check is refused, with what the check prints for it. */
type CheckRefusal = {
    readonly label: string;
    readonly restartArguments: readonly string[];
    readonly checkOutputLine: string;
};

/** The name the composed apps' connections show in `pg_stat_activity`. */
const APPLICATION_NAME: string = "voltis-live-queue-control-commands";

/** The committed override files this file composes over `queue-live-app`. */
const OVERRIDES: LiveAppBase = {
    fixturesRootPath: fileURLToPath(new URL("../fixtures", import.meta.url)),
    fixtureName: "queue-control-commands",
};

/**
 * The environment every spawned command gets: the composed logging config
 * then writes the app's records to `storage/logs/worker.log`, the
 * transport a detached worker keeps.
 */
const SPAWNED_COMMAND_ENVIRONMENT: Readonly<Record<string, string>> = { PROBE_LOG_OUTPUT: "file" };

/** A copy of the fixture's own entry at another path, so a case can tell which entry a supervisor runs. */
const ALTERNATE_ENTRY: string = "alternate-main.ts";

/** An entry whose `queue:work --check` never finishes (`overrides/entry-hanging-on-check.ts`). */
const HANGING_CHECK_ENTRY: string = "entry-hanging-on-check.ts";

/** Where the hanging check writes its pid, relative to the app root. */
const HANGING_CHECK_PID_FILE: string = "storage/hanging-check.pid";

/**
 * An entry whose `queue:work --check` exits 1 at once, having written
 * lines with raw control characters to the capture log
 * (`overrides/entry-failing-check-with-control-output.ts`).
 */
const CONTROL_OUTPUT_CHECK_ENTRY: string = "entry-failing-check-with-control-output.ts";

/**
 * The base fixture's hand-written entry, composed into every root: it
 * boots and dispatches a command itself rather than through
 * `runFromCommandLine()`, so it never hands a worker's lease thread over.
 */
const ENTRY_WITHOUT_HAND_OVER: string = "thread-custom-entry.ts";

/**
 * Pids no process can have: above the largest pid Linux can allocate
 * (pid_max is at most 4194304) and macOS allocates (99998). A file naming
 * one names a process that is certainly dead, and nothing a case starts
 * can be signalled through it.
 */
const NEVER_ALLOCATED_SUPERVISOR_PID: number = 4_194_305;
const NEVER_ALLOCATED_WORKER_PID: number = 4_194_306;
const NEVER_ALLOCATED_SECOND_WORKER_PID: number = 4_194_307;
const NEVER_ALLOCATED_OTHER_SUPERVISOR_PID: number = 4_194_308;

/**
 * How long a whole case may take: several processes boot the app one
 * after another, each worker a start runs and each check a restart runs.
 */
const CASE_TIMEOUT_MS: number = 90_000;

/** How long a spawned command may run before the case fails, longer than a restart's check may take. */
const COMMAND_EXIT_TIMEOUT_MS: number = 120_000;

/** How long the processes a stop or a kill ends may take to be gone. */
const PROCESS_GONE_TIMEOUT_MS: number = 20_000;

/**
 * What `io.sanitise()` strips, apart from the newline, which separates
 * the lines a command writes: every other C0 control, DEL, and every C1
 * control. None may reach the terminal from a value read from a file or
 * from another process.
 */
const CONTROL_CHARACTER_PATTERN: RegExp = /[\u0000-\u0009\u000B-\u001F\u007F-\u009F]/u;

/** Lines only one path of the commands writes, each pinning the path that wrote it. */
const PHRASES = {
    checking: "Checking that the new queue workers can start, before the running ones are stopped...",
    checkPassed:
        "A queue worker can start on the 'database' connection: its tables are ready and its lease thread " +
        "reached the database.",
    checkRefused:
        "The new queue workers could not start (the check exited with code 1), so the running workers were not " +
        "stopped, and keep taking jobs.",
    checkTimedOut:
        `The check that the new queue workers can start did not finish within ${QueueStartCheck.CHECK_TIMEOUT_MS}ms, ` +
        "so it was stopped, and the running workers were not stopped, and keep taking jobs.",
    childOutput: "Child output:",
    stopped: "Queue workers stopped — supervisor pid",
    starting: "queue worker(s) from '",
    notRunning: "Queue workers are not running.",
    staleFilesHint: "Stale instance files remain — clean up with",
    alreadyRunning: "Queue workers are already running from this directory (supervisor pid",
    entryMissing: "Entry file not found at '",
    bundleMissing: "The compiled bundle was not found at '",
    detailsUnavailable: "Worker details are unavailable — ",
    instanceFileError: "QueueInstanceFileError: The queue supervisor's",
    statusUnreadableAdvice:
        "Remove the status file once no queue worker started from this app is still running: 'queue:stop' keeps a " +
        "status file it cannot read.",
    hangingCheck: "This check never finishes: it runs until it is killed.",
} as const;

const liveTest = test.skipIf(liveDatabaseTestsEnabled() === false);
const harness = new LiveDatabaseHarness({ fileTag: "queue_control_commands" });

/** The `sleep` processes standing in for a supervisor or a worker, killed after every case. */
const standInProcesses: Bun.Subprocess[] = [];

/**
 * Processes a case found the pid of but did not start itself, such as a
 * restart's check, SIGKILLed after every case when still running: a
 * check that outlived its restart would keep running past the end of the
 * run, since its restart, and with it the process group the teardown
 * kills, has already exited.
 */
const strayProcessPids: number[] = [];

let noteDirectory: string | undefined;

function overrideFile(relativePath: string): { readonly copyFrom: string }
{
    return { copyFrom: LiveApp.overridePath(relativePath, OVERRIDES) };
}

/** A file of the committed base fixture, `queue-live-app`, to compose at another path. */
function baseFixtureFile(relativePath: string): { readonly copyFrom: string }
{
    return { copyFrom: joinPath(QueueLiveApp.BASE.fixturesRootPath, QueueLiveApp.BASE.fixtureName, relativePath) };
}

/**
 * Composes the fixture with this file's settings and entries, and
 * registers the root with the reaper before any command can start a
 * supervisor from it.
 */
async function composeApp(extraOverrides: FixtureOverrides = {}): Promise<string>
{
    const composedRoot = await QueueLiveApp.compose(harness, APPLICATION_NAME, {
        "config/queue.ts": overrideFile("config/queue.ts"),
        "config/logging.ts": overrideFile("config/logging.ts"),
        [HANGING_CHECK_ENTRY]: overrideFile(HANGING_CHECK_ENTRY),
        [CONTROL_OUTPUT_CHECK_ENTRY]: overrideFile(CONTROL_OUTPUT_CHECK_ENTRY),
        [ALTERNATE_ENTRY]: baseFixtureFile("main.ts"),
        ...extraOverrides,
    });

    DetachedQueueReaper.registerRoot(composedRoot);

    return composedRoot;
}

/** Composes and boots the app in this process, and creates the `database` connection's tables. */
async function bootApp(): Promise<BootedApp>
{
    const composedRoot = await composeApp();
    const application = await LiveApp.boot(composedRoot);
    const queues = await application.container.resolve(QueueManager);

    await (await queues.tableInstallerFor("database")).install();

    return { composedRoot: composedRoot, queues: queues };
}

/** Runs one command of the composed app as a real process, and waits for it to exit. */
async function runCommand(composedRoot: string, commandArguments: readonly string[]): Promise<SubprocessRun>
{
    return await SubprocessApp.runToExit(composedRoot, {
        arguments: commandArguments,
        env: SPAWNED_COMMAND_ENVIRONMENT,
        exitTimeoutMs: COMMAND_EXIT_TIMEOUT_MS,
    });
}

function lockPathOf(composedRoot: string): string
{
    return new QueuePidFile(composedRoot).path;
}

function statusPathOf(composedRoot: string): string
{
    return new QueueStatusFile(composedRoot).path;
}

function captureLogPathOf(composedRoot: string): string
{
    return new QueueCaptureLog(composedRoot).path;
}

function instanceFilesOf(composedRoot: string): InstanceFilePresence
{
    return {
        lock: existsSync(lockPathOf(composedRoot)),
        status: existsSync(statusPathOf(composedRoot)),
        captureLog: existsSync(captureLogPathOf(composedRoot)),
    };
}

function instanceFileContentsOf(composedRoot: string): InstanceFileContents
{
    const lockPath = lockPathOf(composedRoot);
    const statusPath = statusPathOf(composedRoot);

    return {
        lock: existsSync(lockPath) ? readFileSync(lockPath, "utf-8") : null,
        status: existsSync(statusPath) ? readFileSync(statusPath, "utf-8") : null,
    };
}

/** Waits until none of `pids` is running. */
async function waitUntilGone(pids: readonly number[], description: string): Promise<void>
{
    await waitUntil(() => pids.every((pid) => RunningProcesses.isRunning(pid) === false), description, PROCESS_GONE_TIMEOUT_MS);
}

/**
 * Starts the queue's workers with `queue:start` and the arguments given,
 * expecting every one of them to be taking jobs, and hands back the
 * status file the supervisor wrote.
 */
async function startQueue(composedRoot: string, startArguments: readonly string[]): Promise<QueueStatusSnapshot>
{
    const start = await runCommand(composedRoot, ["queue:start", ...startArguments]);

    start.expectExitCode(0);

    const snapshot = QueueInstanceFiles.requireStatusOf(composedRoot);

    expect(snapshot.workers.every((worker) => worker.state === WorkerSlotState.Running)).toBe(true);
    expect(QueueInstanceFiles.lockPidOf(composedRoot)).toBe(snapshot.pid);

    return snapshot;
}

/**
 * Asserts that the supervisor `running` describes is still the one
 * running, with the same workers and the options it was started with: no
 * stop reached it, and no restart replaced it.
 */
function expectSameSupervisorRunning(composedRoot: string, running: QueueStatusSnapshot): void
{
    const now = QueueInstanceFiles.requireStatusOf(composedRoot);

    expect(QueueInstanceFiles.lockPidOf(composedRoot)).toBe(running.pid);
    expect(now.pid).toBe(running.pid);
    expect(RunningProcesses.isRunning(running.pid)).toBe(true);
    expect(QueueInstanceFiles.workerPidsOf(now)).toEqual(QueueInstanceFiles.workerPidsOf(running));
    expect(QueueInstanceFiles.workerPidsOf(running).every((pid) => RunningProcesses.isRunning(pid))).toBe(true);
    expect(now.startOptions).toEqual(running.startOptions);
    expect(now.entry).toBe(running.entry);
}

/**
 * A `sleep` process in a process group of its own, standing in for a
 * live supervisor or worker a hand-written file names. It dies of the
 * first SIGTERM, so a case reading it alive afterwards knows nothing
 * signalled it.
 */
function startStandInProcess(): number
{
    const standIn = Bun.spawn(["sleep", "300"], { detached: true, stdin: "ignore", stdout: "ignore", stderr: "ignore" });

    standInProcesses.push(standIn);

    return standIn.pid;
}

/** Writes the supervisor lock naming `pid`, as a supervisor does. */
function writeLock(composedRoot: string, pid: number): void
{
    new QueuePidFile(composedRoot).write(pid);
}

/** Writes `contents` at the status file's path, as given, for a file no supervisor could have written. */
function writeStatusText(composedRoot: string, contents: string): void
{
    writeFileCreatingDirectory(statusPathOf(composedRoot), contents);
}

/** Writes the status file as a supervisor does. */
function writeStatus(composedRoot: string, snapshot: QueueStatusSnapshot): void
{
    new QueueStatusFile(composedRoot).write(snapshot);
}

/**
 * Writes a status file naming `workerPid` that no supervisor could have
 * written, its stop budget being 0, so a command that reads it must say it
 * cannot read it, never take it for a missing one.
 */
function writeUnreadableStatus(composedRoot: string, supervisorPid: number, workerPid: number): void
{
    writeStatusText(composedRoot, `${JSON.stringify({
        ...TestQueueSnapshots.of({ pid: supervisorPid, workers: [TestQueueSnapshots.worker(1, { pid: workerPid })] }),
        stopBudgetMs: 0,
    })}\n`);
}

/** Why `writeUnreadableStatus`'s file cannot be read, as every command words it. */
const UNREADABLE_STATUS_REASON: string = "its 'stopBudgetMs' must be a whole number of milliseconds from 1 to 2147483647";

function writeFileCreatingDirectory(absolutePath: string, contents: string): void
{
    mkdirSync(dirnamePath(absolutePath), { recursive: true });
    writeFileSync(absolutePath, contents, "utf-8");
}

/** A note file of its own for one case, in the file's note directory. */
function noteFileFor(caseName: string): string
{
    if (noteDirectory === undefined)
    {
        throw new Error("The note directory is made in beforeAll, which has not run.");
    }

    return joinPath(noteDirectory, `${caseName}.jsonl`);
}

/**
 * How many of the application's own rows the test file's schema's
 * `tableName` holds, read on the harness's own connection. The rows on
 * the framework's own queue are left out: this file's default queue
 * connection is a database one, so the Auth module schedules its hourly
 * prune on it, and a worker running as an hour begins queues that job
 * there, which is not what any case in this file counts.
 */
async function rowCountOf(tableName: string): Promise<number>
{
    const result = await harness.adminExecute(
        `select count(*)::int as row_count from ${harness.schemaName}.${tableName} where queue <> $1`,
        [QueueValueDomain.INTERNAL_QUEUE_NAME]
    );

    return (result.rows[0] as { readonly row_count: number }).row_count;
}

/**
 * Queues a `NoteJob` and waits for a running worker to take it, handing
 * back the pid of the worker that ran it: the proof that the queue still
 * has a worker taking jobs.
 */
async function pidOfWorkerTakingNextJob(app: BootedApp, caseName: string): Promise<number>
{
    const noteFile = noteFileFor(caseName);
    const NoteJob = await QueueLiveApp.jobClass(app.composedRoot, "NoteJob");

    await app.queues.push(NoteJob, { noteFile: noteFile, label: caseName }, { connection: "database" });

    const [firstNote] = await waitForValue(
        () => QueueLiveApp.notesIn(noteFile),
        (writtenNotes) => writtenNotes.length > 0,
        `a running worker takes the NoteJob queued by '${caseName}'`,
        15_000
    );

    if (firstNote === undefined)
    {
        throw new Error(`The NoteJob queued by '${caseName}' wrote a note that then went missing.`);
    }

    return firstNote.pid;
}

/** The lines of `text` that draw the box `queue:status` renders: its top and bottom borders and every row between. */
function boxRowsOf(text: string): readonly string[]
{
    return text.split("\n").filter((line) => line.startsWith("│") || line.startsWith("╭") || line.startsWith("╰"));
}

beforeAll(async () =>
{
    if (liveDatabaseTestsEnabled() === false)
    {
        return;
    }

    await harness.start();
    noteDirectory = await mkdtemp(joinPath(tmpdir(), "voltis-queue-control-commands-notes-"));
});

afterAll(async () =>
{
    await harness.stop();

    if (noteDirectory !== undefined)
    {
        await rm(noteDirectory, { recursive: true, force: true });
    }
});

describe("ControlCommands", () =>
{
    // Registered in this order: the reaper reads each root's files and
    // kills what they name, then SubprocessApp kills the commands and
    // removes the roots, then LiveApp shuts the in-process apps down.
    DetachedQueueReaper.installTeardown();
    SubprocessApp.installTeardown();
    LiveApp.installTeardown();

    afterEach(async () =>
    {
        for (const standIn of standInProcesses.splice(0))
        {
            standIn.kill("SIGKILL");
            await standIn.exited;
        }

        for (const strayPid of strayProcessPids.splice(0))
        {
            if (RunningProcesses.isRunning(strayPid))
            {
                process.kill(strayPid, "SIGKILL");
            }
        }
    });

    beforeEach(async () =>
    {
        if (liveDatabaseTestsEnabled() === false)
        {
            return;
        }

        await harness.resetOwnSchemas();
    });

    describe("queue:start refusing before it spawns anything", () =>
    {
        liveTest("a --workers, --queue, --max-jobs or --max-seconds outside its domain exits 2 with the option parser's message, and leaves no supervisor, lock or capture log", async () =>
        {
            const composedRoot = await composeApp();
            const refusals: readonly (readonly [string, string])[] = [
                ["--workers=0", "--workers must be a whole number of at least 1, got '0'."],
                ["--workers=-1", "--workers must be a whole number of at least 1, got '-1'."],
                ["--workers=two", "--workers must be a whole number of at least 1, got 'two'."],
                ["--workers=", "--workers must be a whole number of at least 1, got ''."],
                ["--max-jobs=-0", "--max-jobs must be a whole number of at least 1, got '-0'."],
                ["--max-jobs=1.5", "--max-jobs must be a whole number of at least 1, got '1.5'."],
                ["--max-jobs=1e3", "--max-jobs must be a whole number of at least 1, got '1e3'."],
                ["--max-jobs=NaN", "--max-jobs must be a whole number of at least 1, got 'NaN'."],
                ["--max-jobs=Infinity", "--max-jobs must be a whole number of at least 1, got 'Infinity'."],
                // Past 2^53, where a number no longer holds every integer.
                ["--max-jobs=9007199254740993", "--max-jobs must be a whole number of at least 1, got '9007199254740993'."],
                ["--max-seconds=0", "--max-seconds must be a whole number of at least 1, got '0'."],
                [
                    "--max-seconds=2147484",
                    "--max-seconds can be at most 2147483 (about 24 days), the longest a timer can arm, got 2147484.",
                ],
                ["--queue=a,a", "--queue names 'a' more than once: 'a,a'."],
                ["--queue=a,,b", "The name is empty: two commas in a row, or a comma at the start or end of the list"],
                ["--queue=voltis", "and not 'voltis', the queue the framework keeps for its own jobs."],
                // The zero-width space is shown as an escape, since a terminal shows it as nothing.
                ["--queue=re\u200Bports", "'re\\u{200B}ports' must be a non-empty name"],
            ];

            for (const [option, message] of refusals)
            {
                const run = await runCommand(composedRoot, ["queue:start", option]);

                run.expectExitCode(2);
                expect(run.standardError).toContain(message);
                expect(run.standardOutput).not.toContain(PHRASES.starting);
            }

            // The capture log is opened just before the supervisor is
            // spawned, so its absence means no spawn was even attempted.
            expect(instanceFilesOf(composedRoot)).toEqual({ lock: false, status: false, captureLog: false });
            expect(RunningProcesses.startedFrom(composedRoot)).toEqual([]);
        }, CASE_TIMEOUT_MS);

        liveTest("a queue name carrying an escape sequence is refused with exit 2, the escape shown as its code point and never written to the terminal", async () =>
        {
            const composedRoot = await composeApp();
            const run = await runCommand(composedRoot, ["queue:start", "--queue=re\u001B[2Jports"]);

            run.expectExitCode(2);
            expect(run.standardError).toContain("'re\\u{001B}[2Jports' must be a non-empty name");
            expect(run.standardError).toContain("It holds U+001B, a control character, at position 3.");
            expect(run.terminalText).not.toMatch(CONTROL_CHARACTER_PATTERN);
            expect(instanceFilesOf(composedRoot)).toEqual({ lock: false, status: false, captureLog: false });
        }, CASE_TIMEOUT_MS);

        liveTest("a queue list naming one queue twice around a carriage return and a tab is refused with exit 2, the list echoed without them, since a lone carriage return can overwrite the terminal's line", async () =>
        {
            const composedRoot = await composeApp();
            // Each name is trimmed, so both read as 'a', but the list
            // echoed whole still holds the carriage return and the tab.
            const run = await runCommand(composedRoot, ["queue:start", "--queue=a\u000D,\u0009a"]);

            run.expectExitCode(2);
            expect(run.standardError).toContain("--queue names 'a' more than once: 'a,a'.");
            expect(run.terminalText).not.toMatch(CONTROL_CHARACTER_PATTERN);
            expect(run.terminalText).not.toContain("\r");
            expect(instanceFilesOf(composedRoot)).toEqual({ lock: false, status: false, captureLog: false });
        }, CASE_TIMEOUT_MS);

        liveTest("an empty or blank --connection exits 2, asking for a connection from config/queue.ts, where a worker would only fail as it started", async () =>
        {
            const composedRoot = await composeApp();

            for (const option of ["--connection=", "--connection=   "])
            {
                const run = await runCommand(composedRoot, ["queue:start", option]);

                run.expectExitCode(2);
                expect(run.standardError).toContain("--connection must name a queue connection from config/queue.ts.");
            }

            expect(instanceFilesOf(composedRoot)).toEqual({ lock: false, status: false, captureLog: false });
            expect(RunningProcesses.startedFrom(composedRoot)).toEqual([]);
        }, CASE_TIMEOUT_MS);

        liveTest("--entry with --dist exits 2, since the two choose different entries, and a bad option is refused before a missing entry is looked for", async () =>
        {
            const composedRoot = await composeApp();
            const both = await runCommand(composedRoot, ["queue:start", "--entry=main.ts", "--dist"]);
            const badOptionAndMissingEntry = await runCommand(composedRoot, ["queue:start", "--max-jobs=0", "--entry=nope.ts"]);

            both.expectExitCode(2);
            expect(both.standardError).toContain("Pass either --entry or --dist, not both.");
            badOptionAndMissingEntry.expectExitCode(2);
            expect(badOptionAndMissingEntry.standardError).toContain("--max-jobs must be a whole number of at least 1, got '0'.");
            expect(badOptionAndMissingEntry.terminalText).not.toContain(PHRASES.entryMissing);
            expect(instanceFilesOf(composedRoot)).toEqual({ lock: false, status: false, captureLog: false });
        }, CASE_TIMEOUT_MS);

        liveTest("a missing entry exits 1, naming the path it looked for with its control characters stripped from every line, and spawns nothing", async () =>
        {
            const composedRoot = await composeApp();
            const run = await runCommand(composedRoot, ["queue:start", "--entry=nope\u001B[2J\u0007.ts"]);

            run.expectExitCode(1);
            expect(run.standardOutput).toContain("Starting 1 queue worker(s) from 'nope[2J.ts'...");
            expect(run.standardError).toContain(`${PHRASES.entryMissing}${joinPath(composedRoot, "nope[2J.ts")}'.`);
            expect(run.terminalText).not.toMatch(CONTROL_CHARACTER_PATTERN);
            expect(instanceFilesOf(composedRoot)).toEqual({ lock: false, status: false, captureLog: false });
            expect(RunningProcesses.startedFrom(composedRoot)).toEqual([]);
        }, CASE_TIMEOUT_MS);

        liveTest("--dist with no bundle built exits 1, naming the bundle's path and the build command, and spawns nothing", async () =>
        {
            const composedRoot = await composeApp();
            const run = await runCommand(composedRoot, ["queue:start", "--dist"]);

            run.expectExitCode(1);
            expect(run.standardError).toContain(`${PHRASES.bundleMissing}${joinPath(composedRoot, "dist", "main.compiled.js")}'.`);
            expect(run.standardOutput).toContain("bun voltis build");
            expect(instanceFilesOf(composedRoot)).toEqual({ lock: false, status: false, captureLog: false });
        }, CASE_TIMEOUT_MS);
    });

    describe("queue:start while workers are running", () =>
    {
        liveTest("a second start is refused with exit 1, naming the running supervisor, and spawns nothing: the capture log does not grow, and the same supervisor and workers run on with their own options", async () =>
        {
            const app = await bootApp();
            const running = await startQueue(app.composedRoot, ["--workers=1"]);
            const captureSizeBefore = QueueInstanceFiles.captureLogSizeOf(app.composedRoot);
            const run = await runCommand(app.composedRoot, ["queue:start", "--workers=3", "--max-jobs=5"]);

            run.expectExitCode(1);
            expect(run.standardError).toContain(`${PHRASES.alreadyRunning} ${running.pid}).`);
            expect(run.standardOutput).toContain("bun voltis queue:status");
            expect(QueueInstanceFiles.captureLogSizeOf(app.composedRoot)).toBe(captureSizeBefore);
            expectSameSupervisorRunning(app.composedRoot, running);
        }, CASE_TIMEOUT_MS);
    });

    describe("queue:stop", () =>
    {
        liveTest("lets a running job finish: the job ends of its own accord before the stop returns, its row is gone, and the supervisor, its worker and the instance files go", async () =>
        {
            const app = await bootApp();
            const running = await startQueue(app.composedRoot, ["--workers=1"]);
            const noteFile = noteFileFor("stop-drains");
            const SleepJob = await QueueLiveApp.jobClass(app.composedRoot, "SleepJob");
            const sleepMs = 2_500;

            await app.queues.push(SleepJob, { noteFile: noteFile, sleepMs: sleepMs }, { connection: "database" });
            await waitUntil(
                () => QueueLiveApp.notesIn(noteFile).some((note) => note["started"] === true),
                "the worker starts the SleepJob",
                15_000
            );

            const stop = await runCommand(app.composedRoot, ["queue:stop"]);

            stop.expectExitCode(0);
            expect(stop.standardOutput).toMatch(new RegExp(`${PHRASES.stopped} ${running.pid}, \\d+ms\\.`, "u"));
            // The supervisor stopped its own worker: none was left for the
            // stop to find running after the supervisor had gone.
            expect(stop.terminalText).not.toContain("outlived its supervisor");

            // Read as soon as the stop returns: the job had already ended,
            // having slept its whole time, unstopped by its signal.
            const notes = QueueLiveApp.notesIn(noteFile);
            const startNote = notes.find((note) => note["started"] === true);
            const endNote = notes.find((note) => typeof note["aborted"] === "boolean");

            if (startNote === undefined || endNote === undefined)
            {
                throw new Error(`The SleepJob had not noted both its start and its end when the stop returned: ${Bun.inspect(notes)}.`);
            }

            expect(endNote).toMatchObject({ job: "SleepJob", aborted: false, reason: null, pid: QueueInstanceFiles.workerPidsOf(running)[0] });
            // The notes' times are whole milliseconds, and a timer can fire a
            // little before its delay, so the margin allows for both.
            expect(endNote.at - startNote.at).toBeGreaterThanOrEqual(sleepMs - 25);
            expect(await rowCountOf("jobs")).toBe(0);
            expect(await rowCountOf("failed_jobs")).toBe(0);
            expect(RunningProcesses.isRunning(running.pid)).toBe(false);
            expect(QueueInstanceFiles.workerPidsOf(running).some((pid) => RunningProcesses.isRunning(pid))).toBe(false);
            expect(instanceFilesOf(app.composedRoot)).toMatchObject({ lock: false, status: false });
            expect(RunningProcesses.startedFrom(app.composedRoot)).toEqual([]);
        }, CASE_TIMEOUT_MS);

        liveTest("with nothing running it exits 0, since the stopped state it was asked for already holds", async () =>
        {
            const composedRoot = await composeApp();
            const run = await runCommand(composedRoot, ["queue:stop"]);

            run.expectExitCode(0);
            expect(run.standardOutput).toContain(PHRASES.notRunning);
            expect(run.standardOutput).not.toContain("removed the files");
        }, CASE_TIMEOUT_MS);

        liveTest("a --timeout that is not a positive safe integer of milliseconds exits 2 before anything is signalled", async () =>
        {
            const app = await bootApp();
            const running = await startQueue(app.composedRoot, ["--workers=1"]);

            for (const timeout of ["0", "-5", "-0", "1.5", "abc", "1e21", "9007199254740993", ""])
            {
                const run = await runCommand(app.composedRoot, ["queue:stop", `--timeout=${timeout}`]);

                run.expectExitCode(2);
                expect(run.standardError).toContain(`--timeout must be a positive integer of milliseconds, got '${timeout}'.`);
            }

            expectSameSupervisorRunning(app.composedRoot, running);
        }, CASE_TIMEOUT_MS);
    });

    describe("queue:status", () =>
    {
        liveTest("running: every value read from the status file is shown with its control characters stripped, inside a box whose rows keep one width, and a time that does not parse reads as unknown", async () =>
        {
            const composedRoot = await composeApp();
            const supervisorPid = startStandInProcess();
            const snapshot = TestQueueSnapshots.of({
                pid: supervisorPid,
                // The start time carries an OSC that would retitle the
                // window, so it no longer parses as a time; the heartbeat
                // is not a time at all.
                startedAt: "2026-01-01T00:00:00.000Z\u001B]0;retitled\u0007",
                heartbeatAt: "\u001B[2Jnot a time",
                // A CSI, and the single-character C1 CSI.
                entry: "/srv/app/main\u001B[31m.ts\u009B2J",
                startOptions: {
                    workers: 2,
                    connection: "data\u001B[1mbase\u0000",
                    queues: "high,\u001B[1Alow\r\n",
                    maxJobs: 9,
                    maxSeconds: 60,
                },
                workers: [
                    TestQueueSnapshots.worker(1, {
                        pid: NEVER_ALLOCATED_WORKER_PID,
                        state: WorkerSlotState.Failing,
                        restarts: 3,
                        restartsAt: "soon\u0007",
                        lastExit: { code: null, signal: "SIG\u001B[2KKILL", at: "2026-01-01T00:00:00.000Z" },
                    }),
                    TestQueueSnapshots.worker(2, {
                        pid: NEVER_ALLOCATED_SECOND_WORKER_PID,
                        lastExit: { code: 137, signal: null, at: "2026-01-01T00:00:00.000Z" },
                    }),
                ],
            });

            writeLock(composedRoot, supervisorPid);
            writeStatus(composedRoot, snapshot);

            const filesBefore = instanceFileContentsOf(composedRoot);
            const run = await runCommand(composedRoot, ["queue:status", "--no-ansi"]);

            run.expectExitCode(0);
            expect(run.terminalText).not.toMatch(CONTROL_CHARACTER_PATTERN);

            const rows = boxRowsOf(run.standardOutput);
            const rowText = rows.join("\n");

            expect(rowText).toContain(`running — supervisor pid ${supervisorPid}`);
            expect(rowText).toContain("2 (1 failing, 1 running)");
            expect(rowText).toMatch(/Connection\s+data\[1mbase\s/u);
            expect(rowText).toMatch(/Queues\s+high,\[1Alow\s/u);
            expect(rowText).toMatch(/Entry\s+\/srv\/app\/main\[31m\.ts2J\s/u);
            expect(rowText).toMatch(/Recycle\s+after 9 job\(s\), or after 60s\s/u);
            expect(rowText).toMatch(/Uptime\s+unknown\s/u);
            expect(rowText).toMatch(/Heartbeat\s+unknown\s/u);
            expect(rowText).toContain(
                `failing — pid ${NEVER_ALLOCATED_WORKER_PID}, restarts at an unknown time, 3 restart(s), last exit: SIG[2KKILL`
            );
            expect(rowText).toContain(`running — pid ${NEVER_ALLOCATED_SECOND_WORKER_PID}, 0 restart(s), last exit: code 137`);
            expect(rowText).not.toContain("retitled");
            // A stripped escape no longer counts toward a row's width, so
            // the right border stands in one column on every row.
            expect(new Set(rows.map((row) => Bun.stringWidth(row))).size).toBe(1);
            expect(run.standardError).toContain("A worker is failing: it keeps exiting, and is restarted after a backoff.");
            // Read-only: the files another process owns are left as they were.
            expect(instanceFileContentsOf(composedRoot)).toEqual(filesBefore);
        }, CASE_TIMEOUT_MS);

        liveTest("the lock names a dead supervisor: it exits 1, says the workers are not supervised, shows when the supervisor started with its control characters stripped, names each recorded worker still running and no other, and leaves the files as they were", async () =>
        {
            const composedRoot = await composeApp();
            const survivingWorkerPid = startStandInProcess();

            writeLock(composedRoot, NEVER_ALLOCATED_SUPERVISOR_PID);
            writeStatus(composedRoot, TestQueueSnapshots.of({
                pid: NEVER_ALLOCATED_SUPERVISOR_PID,
                startedAt: "2026-01-01T00:00:00.000Z\u001B]0;retitled\u0007",
                startOptions: { ...TestQueueSnapshots.START_OPTIONS, workers: 2 },
                workers: [
                    TestQueueSnapshots.worker(1, { pid: survivingWorkerPid }),
                    TestQueueSnapshots.worker(2, { pid: NEVER_ALLOCATED_WORKER_PID }),
                ],
            }, 5_000));

            const filesBefore = instanceFileContentsOf(composedRoot);
            const run = await runCommand(composedRoot, ["queue:status", "--no-ansi"]);

            run.expectExitCode(1);
            expect(run.standardError).toContain(
                `Queue workers are not supervised — the supervisor lock names pid ${NEVER_ALLOCATED_SUPERVISOR_PID}, which is dead.`
            );
            expect(run.standardOutput).toContain("so the last one was killed or crashed.");
            expect(run.standardOutput).toContain("Started: 2026-01-01T00:00:00.000Z]0;retitled\n");
            expect(run.standardOutput).toMatch(/Last heartbeat: [56]s ago/u);
            expect(run.standardError).toContain(`Worker 1 (pid ${survivingWorkerPid}) is still running, and is stopping itself.`);
            expect(run.terminalText).not.toContain("Worker 2");
            expect(run.standardOutput).toContain(`Console capture: ${captureLogPathOf(composedRoot)}`);
            expect(run.standardOutput).toContain("bun voltis queue:stop");
            expect(run.terminalText).not.toMatch(CONTROL_CHARACTER_PATTERN);
            expect(instanceFileContentsOf(composedRoot)).toEqual(filesBefore);
            expect(RunningProcesses.isRunning(survivingWorkerPid)).toBe(true);
        }, CASE_TIMEOUT_MS);

        liveTest("after a real supervisor is SIGKILLed it reports the unclean exit with exit 1, leaving the files for queue:stop, which removes them, after which status reads as cleanly stopped", async () =>
        {
            const app = await bootApp();
            const running = await startQueue(app.composedRoot, ["--workers=2"]);

            process.kill(running.pid, "SIGKILL");
            await waitUntilGone([running.pid, ...QueueInstanceFiles.workerPidsOf(running)], "the killed supervisor and the workers it left stop");

            const filesBefore = instanceFileContentsOf(app.composedRoot);
            const status = await runCommand(app.composedRoot, ["queue:status", "--no-ansi"]);

            status.expectExitCode(1);
            expect(status.standardError).toContain(`the supervisor lock names pid ${running.pid}, which is dead.`);
            expect(status.standardOutput).toContain(`Started: ${running.startedAt}\n`);
            expect(status.terminalText).not.toContain("is still running");
            expect(instanceFileContentsOf(app.composedRoot)).toEqual(filesBefore);

            const stop = await runCommand(app.composedRoot, ["queue:stop"]);

            stop.expectExitCode(0);
            expect(stop.standardOutput).toContain(
                "Queue workers are not running — removed the files a supervisor that was killed or crashed left behind."
            );
            expect(instanceFilesOf(app.composedRoot)).toMatchObject({ lock: false, status: false });

            const afterStop = await runCommand(app.composedRoot, ["queue:status", "--no-ansi"]);

            afterStop.expectExitCode(1);
            expect(afterStop.standardOutput).toContain(PHRASES.notRunning);
            expect(afterStop.standardOutput).not.toContain(PHRASES.staleFilesHint);
        }, CASE_TIMEOUT_MS);

        liveTest("a live supervisor whose status file is missing, unreadable or another supervisor's exits 0 naming the supervisor, and says which of the three keeps the worker details unavailable, never showing another supervisor's workers", async () =>
        {
            const composedRoot = await composeApp();
            const supervisorPid = startStandInProcess();
            const statusPath = statusPathOf(composedRoot);
            const otherSupervisorStatus = `${JSON.stringify(TestQueueSnapshots.of({
                pid: NEVER_ALLOCATED_SUPERVISOR_PID,
                workers: [TestQueueSnapshots.worker(1, { pid: NEVER_ALLOCATED_WORKER_PID })],
            }))}\n`;
            const variants: readonly (readonly [string | null, string])[] = [
                [null, "the status file is missing."],
                ["", `the status file at '${statusPath}' cannot be read: its contents are not valid JSON.`],
                ["{\"pid\": ", `the status file at '${statusPath}' cannot be read: its contents are not valid JSON.`],
                [otherSupervisorStatus, `the status file names another supervisor, pid ${NEVER_ALLOCATED_SUPERVISOR_PID}.`],
            ];

            writeLock(composedRoot, supervisorPid);

            for (const [statusContents, why] of variants)
            {
                rmSync(statusPath, { force: true });

                if (statusContents !== null)
                {
                    writeStatusText(composedRoot, statusContents);
                }

                const run = await runCommand(composedRoot, ["queue:status", "--no-ansi"]);

                run.expectExitCode(0);
                expect(run.standardOutput).toContain(`Queue workers are supervised — supervisor pid ${supervisorPid}.`);
                expect(run.standardError).toContain(`${PHRASES.detailsUnavailable}${why}`);
                expect(run.terminalText).not.toContain("Voltis Queue");
                expect(run.terminalText).not.toContain(String(NEVER_ALLOCATED_WORKER_PID));
            }
        }, CASE_TIMEOUT_MS);

        // Regression: each command failed with a bare EISDIR that named no
        // path, and queue:start found the directory only after it had
        // spawned a supervisor, which failed at its first status write.
        liveTest("regression: a directory where the status file should be fails queue:status, queue:stop, queue:restart and queue:start with exit 1, naming the path and what to remove, signalling nothing and spawning nothing", async () =>
        {
            const composedRoot = await composeApp();
            const supervisorPid = startStandInProcess();
            const statusPath = statusPathOf(composedRoot);

            writeLock(composedRoot, supervisorPid);
            mkdirSync(statusPath, { recursive: true });

            for (const command of ["queue:status", "queue:stop", "queue:restart", "queue:start"])
            {
                const run = await runCommand(composedRoot, [command, "--no-ansi"]);

                run.expectExitCode(1);
                expect(run.standardError).toContain(
                    `${PHRASES.instanceFileError} status file cannot be used: '${statusPath}' holds a directory where the status ` +
                    "file should be"
                );
                expect(run.standardError).toContain(`Remove what is at '${statusPath}', then run the command again`);
                expect(run.terminalText).not.toContain("EISDIR");
                expect(run.terminalText).not.toContain("Queue workers are supervised");
                expect(run.terminalText).not.toContain(PHRASES.notRunning);
                expect(run.terminalText).not.toContain(PHRASES.checking);
            }

            expect(RunningProcesses.isRunning(supervisorPid)).toBe(true);
            expect(instanceFilesOf(composedRoot).captureLog).toBe(false);
            expect(RunningProcesses.startedFrom(composedRoot)).toEqual([]);

            // The reaper reads the status file too, and would stop at the directory.
            rmSync(statusPath, { recursive: true });
        }, CASE_TIMEOUT_MS);

        liveTest("a directory where the lock should be fails queue:start with exit 1 before it spawns anything, naming the lock's path", async () =>
        {
            const composedRoot = await composeApp();
            const lockPath = lockPathOf(composedRoot);

            mkdirSync(lockPath, { recursive: true });

            const run = await runCommand(composedRoot, ["queue:start", "--no-ansi"]);

            run.expectExitCode(1);
            expect(run.standardError).toContain(`${PHRASES.instanceFileError} lock cannot be used: '${lockPath}' holds a directory`);
            expect(instanceFilesOf(composedRoot).captureLog).toBe(false);
            expect(RunningProcesses.startedFrom(composedRoot)).toEqual([]);

            rmSync(lockPath, { recursive: true });
        }, CASE_TIMEOUT_MS);

        // Regression: a status file that could not be read was taken for a
        // missing one, so queue:stop took it that the supervisor had stopped
        // its own workers, removed the files and left the worker running.
        liveTest("regression: a status file that cannot be read, beside a lock naming a dead supervisor, is named with why by queue:status, and queue:stop exits 1 keeping both files and the worker it records untouched", async () =>
        {
            const composedRoot = await composeApp();
            const workerPid = startStandInProcess();
            const statusPath = statusPathOf(composedRoot);

            writeLock(composedRoot, NEVER_ALLOCATED_SUPERVISOR_PID);
            writeUnreadableStatus(composedRoot, NEVER_ALLOCATED_SUPERVISOR_PID, workerPid);

            const filesBefore = instanceFileContentsOf(composedRoot);
            const status = await runCommand(composedRoot, ["queue:status", "--no-ansi"]);

            status.expectExitCode(1);
            expect(status.standardError).toContain(
                `${PHRASES.detailsUnavailable}the status file at '${statusPath}' cannot be read: ${UNREADABLE_STATUS_REASON}.`
            );
            expect(status.standardOutput).toContain(PHRASES.statusUnreadableAdvice);
            expect(status.standardOutput).not.toContain("bun voltis queue:stop");

            const stop = await runCommand(composedRoot, ["queue:stop"]);

            stop.expectExitCode(1);
            expect(stop.standardError).toContain(
                `The queue supervisor the lock names (pid ${NEVER_ALLOCATED_SUPERVISOR_PID}) is not running, but the status ` +
                `file at '${statusPath}' cannot be read: ${UNREADABLE_STATUS_REASON}. The workers it records could not be ` +
                "found, so whether they have stopped is not confirmed, and the instance files were kept."
            );
            expect(stop.terminalText).not.toContain(PHRASES.notRunning);
            expect(RunningProcesses.isRunning(workerPid)).toBe(true);
            expect(instanceFileContentsOf(composedRoot)).toEqual(filesBefore);

            // The reaper reads the status file too, and would warn of it.
            rmSync(statusPath);
        }, CASE_TIMEOUT_MS);

        // Regression: a status file naming another supervisor was removed
        // with the dead lock, its workers never checked.
        liveTest("regression: a status file naming another supervisor than the dead one the lock names is kept as it was by queue:stop, which exits 1 naming that supervisor, removes the lock, and signals none of its workers", async () =>
        {
            const composedRoot = await composeApp();
            const workerPid = startStandInProcess();

            writeLock(composedRoot, NEVER_ALLOCATED_SUPERVISOR_PID);
            writeStatus(composedRoot, TestQueueSnapshots.of({
                pid: NEVER_ALLOCATED_OTHER_SUPERVISOR_PID,
                workers: [TestQueueSnapshots.worker(1, { pid: workerPid })],
            }));

            const statusBefore = instanceFileContentsOf(composedRoot).status;
            const stop = await runCommand(composedRoot, ["queue:stop"]);

            stop.expectExitCode(1);
            expect(stop.standardError).toContain(
                `names another supervisor, pid ${NEVER_ALLOCATED_OTHER_SUPERVISOR_PID}, so it was left in place, and the ` +
                "workers it records were neither checked nor stopped."
            );
            expect(stop.standardOutput).toContain("bun voltis queue:status");
            expect(RunningProcesses.isRunning(workerPid)).toBe(true);
            expect(instanceFileContentsOf(composedRoot)).toEqual({ lock: null, status: statusBefore });
        }, CASE_TIMEOUT_MS);

        // Regression: with no usable lock the status file's own supervisor
        // was never checked, so its workers were signalled while it ran on,
        // the files were removed, and the live supervisor went unreported.
        liveTest("regression: with no lock, a running supervisor whose status file's heartbeat is fresh is reported by queue:status as running without its lock, and queue:stop stops it and then the worker it left, removing both files", async () =>
        {
            const composedRoot = await composeApp();
            const supervisorPid = startStandInProcess();
            const workerPid = startStandInProcess();

            writeStatus(composedRoot, TestQueueSnapshots.of({
                pid: supervisorPid,
                workers: [TestQueueSnapshots.worker(1, { pid: workerPid })],
            }));

            const status = await runCommand(composedRoot, ["queue:status", "--no-ansi"]);

            status.expectExitCode(1);
            expect(status.standardError).toContain(
                `the status file names pid ${supervisorPid}, which is running and wrote its heartbeat recently: the ` +
                "supervisor is running without its lock."
            );
            expect(status.terminalText).not.toContain(PHRASES.notRunning);

            const stop = await runCommand(composedRoot, ["queue:stop"]);

            stop.expectExitCode(0);
            expect(stop.standardOutput).toMatch(new RegExp(`${PHRASES.stopped} ${supervisorPid}, \\d+ms\\.`, "u"));
            expect(stop.standardError).toContain(`Worker 1 (pid ${workerPid}) outlived its supervisor, and was stopped.`);
            await waitUntilGone([supervisorPid, workerPid], "the stand-in supervisor and worker stop");
            expect(instanceFilesOf(composedRoot)).toMatchObject({ lock: false, status: false });
        }, CASE_TIMEOUT_MS);

        liveTest("with no lock, a running process named by a status file whose heartbeat is stale is signalled by nothing: queue:status and queue:stop exit 1 with a ps -p hint, and the files and both processes are left as they were", async () =>
        {
            const composedRoot = await composeApp();
            const supervisorPid = startStandInProcess();
            const workerPid = startStandInProcess();

            writeStatus(composedRoot, TestQueueSnapshots.of({
                pid: supervisorPid,
                workers: [TestQueueSnapshots.worker(1, { pid: workerPid })],
            }, 3_600_000));

            const filesBefore = instanceFileContentsOf(composedRoot);
            const status = await runCommand(composedRoot, ["queue:status", "--no-ansi"]);
            const stop = await runCommand(composedRoot, ["queue:stop"]);

            status.expectExitCode(1);
            expect(status.standardError).toContain(`but its heartbeat is too old to show that pid ${supervisorPid} is still the supervisor`);
            expect(status.standardOutput).toContain(`ps -p ${supervisorPid}`);
            stop.expectExitCode(1);
            expect(stop.standardError).toContain("Nothing was signalled and the instance files were kept");
            expect(stop.standardOutput).toContain(`ps -p ${supervisorPid}`);
            expect(RunningProcesses.isRunning(supervisorPid)).toBe(true);
            expect(RunningProcesses.isRunning(workerPid)).toBe(true);
            expect(instanceFileContentsOf(composedRoot)).toEqual(filesBefore);

            // The reaper stops only what a lock names, so the status file goes here.
            rmSync(statusPathOf(composedRoot));
        }, CASE_TIMEOUT_MS);

        liveTest("with no lock it exits 1 saying the workers are not running, pointing at queue:stop only when a malformed lock or a status file is left, and removing neither", async () =>
        {
            const composedRoot = await composeApp();
            const nothing = await runCommand(composedRoot, ["queue:status", "--no-ansi"]);

            nothing.expectExitCode(1);
            expect(nothing.standardOutput).toContain(PHRASES.notRunning);
            expect(nothing.standardOutput).not.toContain(PHRASES.staleFilesHint);

            writeFileCreatingDirectory(lockPathOf(composedRoot), "not a pid\n");

            const malformedLock = await runCommand(composedRoot, ["queue:status", "--no-ansi"]);

            malformedLock.expectExitCode(1);
            expect(malformedLock.standardOutput).toContain(PHRASES.notRunning);
            expect(malformedLock.standardOutput).toContain(PHRASES.staleFilesHint);
            expect(readFileSync(lockPathOf(composedRoot), "utf-8")).toBe("not a pid\n");

            rmSync(lockPathOf(composedRoot));
            writeStatus(composedRoot, TestQueueSnapshots.of({
                pid: NEVER_ALLOCATED_SUPERVISOR_PID,
                workers: [TestQueueSnapshots.worker(1, { pid: NEVER_ALLOCATED_WORKER_PID })],
            }));

            const orphanedStatus = await runCommand(composedRoot, ["queue:status", "--no-ansi"]);

            orphanedStatus.expectExitCode(1);
            expect(orphanedStatus.standardOutput).toContain(PHRASES.staleFilesHint);
            expect(instanceFilesOf(composedRoot)).toMatchObject({ lock: false, status: true });

            writeUnreadableStatus(composedRoot, NEVER_ALLOCATED_SUPERVISOR_PID, NEVER_ALLOCATED_WORKER_PID);

            const unreadableStatus = await runCommand(composedRoot, ["queue:status", "--no-ansi"]);

            unreadableStatus.expectExitCode(1);
            expect(unreadableStatus.standardError).toContain(
                `The status file at '${statusPathOf(composedRoot)}' cannot be read: ${UNREADABLE_STATUS_REASON}.`
            );
            expect(unreadableStatus.standardOutput).toContain(PHRASES.statusUnreadableAdvice);
            expect(unreadableStatus.standardOutput).not.toContain(PHRASES.staleFilesHint);

            rmSync(statusPathOf(composedRoot));
        }, CASE_TIMEOUT_MS);
    });

    describe("queue:restart restarting what was running", () =>
    {
        liveTest("with no options it checks that new workers can start, stops the running ones, then starts a new supervisor with the recorded worker count, connection, queues, recycle limits and entry", async () =>
        {
            const app = await bootApp();
            const alternateEntryPath = realpathSync(joinPath(app.composedRoot, ALTERNATE_ENTRY));
            const first = await startQueue(app.composedRoot, [
                "--workers=2",
                "--connection=database",
                "--queue=default,other",
                "--max-jobs=50",
                "--max-seconds=600",
                `--entry=${ALTERNATE_ENTRY}`,
            ]);
            const captureSizeBefore = QueueInstanceFiles.captureLogSizeOf(app.composedRoot);
            const restart = await runCommand(app.composedRoot, ["queue:restart"]);

            restart.expectExitCode(0);

            const second = QueueInstanceFiles.requireStatusOf(app.composedRoot);

            expect(second.pid).not.toBe(first.pid);
            expect(RunningProcesses.isRunning(second.pid)).toBe(true);
            expect(RunningProcesses.isRunning(first.pid)).toBe(false);
            expect(QueueInstanceFiles.workerPidsOf(first).some((pid) => RunningProcesses.isRunning(pid))).toBe(false);
            expect(first.startOptions).toEqual({
                workers: 2,
                connection: "database",
                queues: "default,other",
                maxJobs: 50,
                maxSeconds: 600,
            });
            expect(second.startOptions).toEqual(first.startOptions);
            expect(first.entry).toBe(alternateEntryPath);
            expect(second.entry).toBe(alternateEntryPath);
            expect(second.workers.map((worker) => worker.state)).toEqual([WorkerSlotState.Running, WorkerSlotState.Running]);

            // The workers really run what was recorded, not just the file saying so.
            for (const workerPid of QueueInstanceFiles.workerPidsOf(second))
            {
                expect(RunningProcesses.commandLineOf(workerPid)).toContain(
                    `${alternateEntryPath} queue:work --detached --no-ansi --connection=database --queue=default,other ` +
                    "--max-jobs=50 --max-seconds=600"
                );
            }

            // The check ran and passed before the running workers were
            // stopped, and the start followed the stop.
            const checkingAt = restart.standardOutput.indexOf(PHRASES.checking);
            const stoppedAt = restart.standardOutput.indexOf(`${PHRASES.stopped} ${first.pid}`);
            const startingAt = restart.standardOutput.indexOf(PHRASES.starting);
            const runningAt = restart.standardOutput.indexOf(`Queue workers running — supervisor pid ${second.pid}`);

            expect(checkingAt).toBeGreaterThanOrEqual(0);
            expect(stoppedAt).toBeGreaterThan(checkingAt);
            expect(startingAt).toBeGreaterThan(stoppedAt);
            expect(runningAt).toBeGreaterThan(startingAt);
            expect(QueueInstanceFiles.captureLogTextAfter(app.composedRoot, captureSizeBefore)).toContain(PHRASES.checkPassed);
        }, CASE_TIMEOUT_MS);

        liveTest("each option given replaces the one recorded, and every option not given keeps the recorded value", async () =>
        {
            const app = await bootApp();

            await startQueue(app.composedRoot, [
                "--workers=2",
                "--connection=database",
                "--queue=default,other",
                "--max-jobs=50",
                "--max-seconds=600",
                `--entry=${ALTERNATE_ENTRY}`,
            ]);

            const firstRestart = await runCommand(app.composedRoot, [
                "queue:restart",
                "--workers=1",
                "--queue=other",
                "--max-jobs=7",
                "--entry=main.ts",
            ]);

            firstRestart.expectExitCode(0);

            const afterFirst = QueueInstanceFiles.requireStatusOf(app.composedRoot);

            expect(afterFirst.startOptions).toEqual({
                workers: 1,
                connection: "database",
                queues: "other",
                maxJobs: 7,
                maxSeconds: 600,
            });
            expect(afterFirst.entry).toBe(realpathSync(joinPath(app.composedRoot, "main.ts")));
            expect(afterFirst.workers).toHaveLength(1);

            const secondRestart = await runCommand(app.composedRoot, ["queue:restart", "--max-seconds=60", "--workers=2"]);

            secondRestart.expectExitCode(0);

            const afterSecond = QueueInstanceFiles.requireStatusOf(app.composedRoot);

            expect(afterSecond.startOptions).toEqual({
                workers: 2,
                connection: "database",
                queues: "other",
                maxJobs: 7,
                maxSeconds: 60,
            });
            expect(afterSecond.entry).toBe(afterFirst.entry);
            expect(afterSecond.workers.map((worker) => worker.state)).toEqual([WorkerSlotState.Running, WorkerSlotState.Running]);
        }, CASE_TIMEOUT_MS);

        liveTest("with nothing running it starts without a check, since a failed start would leave no running workers without one", async () =>
        {
            const app = await bootApp();
            const first = await startQueue(app.composedRoot, ["--workers=1"]);

            (await runCommand(app.composedRoot, ["queue:stop"])).expectExitCode(0);

            const captureSizeBefore = QueueInstanceFiles.captureLogSizeOf(app.composedRoot);
            const restart = await runCommand(app.composedRoot, ["queue:restart"]);

            restart.expectExitCode(0);
            expect(restart.standardOutput.startsWith(PHRASES.notRunning)).toBe(true);
            expect(restart.standardOutput).not.toContain(PHRASES.checking);
            expect(QueueInstanceFiles.captureLogTextAfter(app.composedRoot, captureSizeBefore)).not.toContain(PHRASES.checkPassed);

            const started = QueueInstanceFiles.requireStatusOf(app.composedRoot);

            expect(started.pid).not.toBe(first.pid);
            expect(RunningProcesses.isRunning(started.pid)).toBe(true);
            expect(started.workers.map((worker) => worker.state)).toEqual([WorkerSlotState.Running]);
        }, CASE_TIMEOUT_MS);
    });

    describe("queue:restart refusing before it stops anything", () =>
    {
        liveTest("a missing entry exits 1 naming it, before any check or stop: one given with --entry or --dist, and a recorded entry since removed", async () =>
        {
            const app = await bootApp();
            const alternateEntryPath = realpathSync(joinPath(app.composedRoot, ALTERNATE_ENTRY));
            const running = await startQueue(app.composedRoot, ["--workers=1", `--entry=${ALTERNATE_ENTRY}`]);
            const givenEntry = await runCommand(app.composedRoot, ["queue:restart", "--entry=nope.ts"]);
            const missingBundle = await runCommand(app.composedRoot, ["queue:restart", "--dist"]);

            rmSync(alternateEntryPath);

            const removedRecordedEntry = await runCommand(app.composedRoot, ["queue:restart"]);

            givenEntry.expectExitCode(1);
            expect(givenEntry.standardError).toContain(`${PHRASES.entryMissing}${joinPath(app.composedRoot, "nope.ts")}'.`);
            missingBundle.expectExitCode(1);
            expect(missingBundle.standardError).toContain(PHRASES.bundleMissing);
            expect(missingBundle.standardOutput).toContain("bun voltis build");
            removedRecordedEntry.expectExitCode(1);
            expect(removedRecordedEntry.standardError).toContain(`${PHRASES.entryMissing}${alternateEntryPath}'.`);

            for (const run of [givenEntry, missingBundle, removedRecordedEntry])
            {
                expect(run.terminalText).not.toContain(PHRASES.checking);
                expect(run.terminalText).not.toContain(PHRASES.stopped);
            }

            expectSameSupervisorRunning(app.composedRoot, running);
        }, CASE_TIMEOUT_MS);

        liveTest("a bad option given to it exits 2 before any check or stop, so the running workers are never left waiting on a mistake", async () =>
        {
            const app = await bootApp();
            const running = await startQueue(app.composedRoot, ["--workers=1"]);
            const refusals: readonly (readonly [readonly string[], string])[] = [
                [["--max-jobs=0"], "--max-jobs must be a whole number of at least 1, got '0'."],
                [["--queue=voltis"], "and not 'voltis', the queue the framework keeps for its own jobs."],
                [["--connection="], "--connection must name a queue connection from config/queue.ts."],
                [["--timeout=0"], "--timeout must be a positive integer of milliseconds, got '0'."],
                [["--entry=main.ts", "--dist"], "Pass either --entry or --dist, not both."],
            ];

            for (const [restartArguments, message] of refusals)
            {
                const run = await runCommand(app.composedRoot, ["queue:restart", ...restartArguments]);

                run.expectExitCode(2);
                expect(run.standardError).toContain(message);
                expect(run.terminalText).not.toContain(PHRASES.checking);
            }

            expectSameSupervisorRunning(app.composedRoot, running);
        }, CASE_TIMEOUT_MS);

        liveTest("a recorded option the parser refuses exits 2, the status file's value shown escaped and never written raw, and nothing is checked or signalled", async () =>
        {
            const composedRoot = await composeApp();
            const supervisorPid = startStandInProcess();

            writeLock(composedRoot, supervisorPid);
            writeStatus(composedRoot, TestQueueSnapshots.of({
                pid: supervisorPid,
                entry: joinPath(composedRoot, "main.ts"),
                startOptions: { ...TestQueueSnapshots.START_OPTIONS, queues: "vol\u001B[31mtis" },
                workers: [TestQueueSnapshots.worker(1, { pid: NEVER_ALLOCATED_WORKER_PID })],
            }));

            const filesBefore = instanceFileContentsOf(composedRoot);
            const run = await runCommand(composedRoot, ["queue:restart"]);

            run.expectExitCode(2);
            expect(run.standardError).toContain("'vol\\u{001B}[31mtis' must be a non-empty name");
            expect(run.standardError).toContain("It holds U+001B, a control character, at position 4.");
            expect(run.terminalText).not.toMatch(CONTROL_CHARACTER_PATTERN);
            expect(run.terminalText).not.toContain(PHRASES.checking);
            expect(RunningProcesses.isRunning(supervisorPid)).toBe(true);
            expect(instanceFileContentsOf(composedRoot)).toEqual(filesBefore);
        }, CASE_TIMEOUT_MS);
    });

    describe("queue:restart checking the new workers can start, before it stops the running ones", () =>
    {
        liveTest("regression: an unknown connection is refused by the check, so the running workers are not stopped and keep taking jobs, where the restart used to stop them and then fail to start new ones, leaving the queue with no worker", async () =>
        {
            const app = await bootApp();
            const running = await startQueue(app.composedRoot, ["--workers=1"]);
            const restart = await runCommand(app.composedRoot, ["queue:restart", "--connection=nosuch"]);

            restart.expectExitCode(1);
            expect(restart.standardOutput).toContain(PHRASES.checking);
            expect(restart.standardError).toContain(PHRASES.checkRefused);
            expect(restart.standardError).toContain(
                "UnknownQueueConnectionError: No queue connection named 'nosuch' is configured. Configured connections: " +
                "sync, database, missing."
            );
            expect(restart.terminalText).not.toContain(PHRASES.stopped);
            expect(restart.terminalText).not.toContain(PHRASES.starting);
            expectSameSupervisorRunning(app.composedRoot, running);
            expect(await pidOfWorkerTakingNextJob(app, "after-unknown-connection")).toBe(QueueInstanceFiles.workerPidsOf(running)[0]);
        }, CASE_TIMEOUT_MS);

        const checkRefusals: readonly CheckRefusal[] = [
            {
                label: "a connection whose tables are missing",
                restartArguments: ["--connection=missing"],
                checkOutputLine:
                    "QueueTablesMissingError: Queue connection 'missing' is missing one or more of its tables: " +
                    "ctl_missing_jobs, ctl_missing_failed_jobs, ctl_missing_job_schedules.",
            },
            {
                label: "a sync connection",
                restartArguments: ["--connection=sync"],
                checkOutputLine:
                    "QueueDriverNotWorkableError: Queue connection 'sync' runs its jobs inside the process that queues them",
            },
            {
                label: "an entry that never hands the lease thread over",
                restartArguments: [`--entry=${ENTRY_WITHOUT_HAND_OVER}`],
                checkOutputLine:
                    "LeaseThreadStartError: The worker for queue connection 'database' could not start the thread that " +
                    "keeps its jobs' leases, so it takes no job: A queue worker's lease thread tried to boot the " +
                    "application, and was refused.",
            },
        ];

        for (const refusal of checkRefusals)
        {
            liveTest(`${refusal.label}: the check exits 1, the restart exits 1 saying the running workers were not stopped and showing the check's output, and the same supervisor runs on`, async () =>
            {
                const app = await bootApp();
                const running = await startQueue(app.composedRoot, ["--workers=1"]);
                const restart = await runCommand(app.composedRoot, ["queue:restart", ...refusal.restartArguments]);

                restart.expectExitCode(1);
                expect(restart.standardOutput).toContain(PHRASES.checking);
                expect(restart.standardOutput).toContain(`Full output: ${captureLogPathOf(app.composedRoot)}`);
                expect(restart.standardError).toContain(PHRASES.checkRefused);

                const childOutputAt = restart.standardError.indexOf(PHRASES.childOutput);

                expect(childOutputAt).toBeGreaterThanOrEqual(0);
                expect(restart.standardError.indexOf(refusal.checkOutputLine)).toBeGreaterThan(childOutputAt);
                expect(restart.terminalText).not.toContain(PHRASES.stopped);
                expectSameSupervisorRunning(app.composedRoot, running);
            }, CASE_TIMEOUT_MS);
        }

        liveTest("the check's output it shows is stripped of control characters line by line, each line kept on its own, since the check's output comes from another process", async () =>
        {
            const app = await bootApp();
            const running = await startQueue(app.composedRoot, ["--workers=1"]);
            const restart = await runCommand(app.composedRoot, ["queue:restart", `--entry=${CONTROL_OUTPUT_CHECK_ENTRY}`]);

            restart.expectExitCode(1);
            expect(restart.standardError).toContain(PHRASES.checkRefused);
            expect(restart.standardError).toContain(
                `${PHRASES.childOutput}\n]0;retitledThe check failed[2K on purpose.\n[1AA second line.\n`
            );
            expect(restart.terminalText).not.toMatch(CONTROL_CHARACTER_PATTERN);
            expectSameSupervisorRunning(app.composedRoot, running);
        }, CASE_TIMEOUT_MS);

        liveTest("a connection name written to spoof the terminal is refused with exit 2 before any check, its escapes shown as code points and never written raw, and the same supervisor runs on", async () =>
        {
            const app = await bootApp();
            const running = await startQueue(app.composedRoot, ["--workers=1"]);
            const restart = await runCommand(app.composedRoot, ["queue:restart", "--connection=nosu\u001B]0;spoofed\u0007ch"]);

            restart.expectExitCode(2);
            expect(restart.standardError).toContain(
                "--connection takes the name of a queue connection from config/queue.ts, and 'nosu\\u{001B}]0;spoofed\\u{0007}ch' must be"
            );
            expect(restart.terminalText).not.toContain(PHRASES.checking);
            expect(restart.terminalText).not.toMatch(CONTROL_CHARACTER_PATTERN);
            expectSameSupervisorRunning(app.composedRoot, running);
        }, CASE_TIMEOUT_MS);

        liveTest("a check that does not finish within its time limit is killed, and the restart exits 1 saying the running workers were not stopped, with the check's output, and the same supervisor runs on", async () =>
        {
            const app = await bootApp();
            const running = await startQueue(app.composedRoot, ["--workers=1"]);
            const restart = await runCommand(app.composedRoot, ["queue:restart", `--entry=${HANGING_CHECK_ENTRY}`]);
            const checkPid = Number(readFileSync(joinPath(app.composedRoot, HANGING_CHECK_PID_FILE), "utf-8").trim());

            strayProcessPids.push(checkPid);

            restart.expectExitCode(1);
            expect(restart.elapsedMs).toBeGreaterThanOrEqual(QueueStartCheck.CHECK_TIMEOUT_MS);
            expect(restart.standardOutput).toContain(PHRASES.checking);
            expect(restart.standardError).toContain(PHRASES.checkTimedOut);
            expect(restart.standardError.indexOf(PHRASES.hangingCheck)).toBeGreaterThan(restart.standardError.indexOf(PHRASES.childOutput));
            expect(restart.terminalText).not.toContain(PHRASES.stopped);
            expect(RunningProcesses.isRunning(checkPid)).toBe(false);
            expectSameSupervisorRunning(app.composedRoot, running);
        }, QueueStartCheck.CHECK_TIMEOUT_MS + CASE_TIMEOUT_MS);

        liveTest("a status file left by a supervisor that has gone still counts as workers that may be running, so the check runs and its refusal stops nothing the file records", async () =>
        {
            const composedRoot = await composeApp();
            const recordedWorkerPid = startStandInProcess();

            writeStatus(composedRoot, TestQueueSnapshots.of({
                pid: NEVER_ALLOCATED_SUPERVISOR_PID,
                entry: joinPath(composedRoot, "main.ts"),
                workers: [TestQueueSnapshots.worker(1, { pid: recordedWorkerPid })],
            }));

            const filesBefore = instanceFileContentsOf(composedRoot);
            const restart = await runCommand(composedRoot, ["queue:restart", "--connection=nosuch"]);

            restart.expectExitCode(1);
            expect(restart.standardOutput).toContain(PHRASES.checking);
            expect(restart.standardError).toContain(PHRASES.checkRefused);
            expect(RunningProcesses.isRunning(recordedWorkerPid)).toBe(true);
            expect(instanceFileContentsOf(composedRoot)).toEqual(filesBefore);

            // A status file that cannot be read may still name running
            // workers, so it counts the same.
            writeUnreadableStatus(composedRoot, NEVER_ALLOCATED_SUPERVISOR_PID, recordedWorkerPid);

            const unreadableFilesBefore = instanceFileContentsOf(composedRoot);
            const unreadableRestart = await runCommand(composedRoot, ["queue:restart", "--connection=nosuch"]);

            unreadableRestart.expectExitCode(1);
            expect(unreadableRestart.standardOutput).toContain(PHRASES.checking);
            expect(unreadableRestart.standardError).toContain(PHRASES.checkRefused);
            expect(RunningProcesses.isRunning(recordedWorkerPid)).toBe(true);
            expect(instanceFileContentsOf(composedRoot)).toEqual(unreadableFilesBefore);

            // The reaper reads the status file too, and would warn of it.
            rmSync(statusPathOf(composedRoot));
        }, CASE_TIMEOUT_MS);

        liveTest("a lock naming a live process, with no status file, counts as workers that may be running, so the check runs and its refusal signals nothing", async () =>
        {
            const composedRoot = await composeApp();
            const supervisorPid = startStandInProcess();

            writeLock(composedRoot, supervisorPid);

            const restart = await runCommand(composedRoot, ["queue:restart", "--connection=nosuch"]);

            restart.expectExitCode(1);
            expect(restart.standardOutput).toContain(PHRASES.checking);
            expect(restart.standardError).toContain(PHRASES.checkRefused);
            expect(RunningProcesses.isRunning(supervisorPid)).toBe(true);
            expect(instanceFileContentsOf(composedRoot)).toEqual({ lock: `${supervisorPid}\n`, status: null });
        }, CASE_TIMEOUT_MS);
    });
});
