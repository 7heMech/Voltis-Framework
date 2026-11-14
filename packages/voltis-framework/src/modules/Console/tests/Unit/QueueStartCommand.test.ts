import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname as dirnamePath, join as joinPath } from "node:path";

import { CommandContext } from "@voltis/modules/Console/CommandContext";
import { QueueStartCommand } from "@voltis/modules/Console/Commands/QueueStartCommand";
import { CommandFailedError } from "@voltis/modules/Console/Errors/CommandFailedError";
import { NotAVoltisAppRootError } from "@voltis/modules/Console/Errors/NotAVoltisAppRootError";
import { Input } from "@voltis/modules/Console/Input/Input";
import { SignalTrapRegistry } from "@voltis/modules/Console/Invocation/SignalTrapRegistry";
import { AnsiMode } from "@voltis/modules/Console/Io/AnsiMode";
import { ConsoleIo } from "@voltis/modules/Console/Io/ConsoleIo";
import { Verbosity } from "@voltis/modules/Console/Io/Verbosity";
import { ExitCode } from "@voltis/modules/Console/Types/ExitCode";
import { QueueValueDomain } from "@voltis/modules/Queue/Internal/QueueValueDomain";
import { QueueCaptureLog } from "@voltis/modules/Queue/Supervisor/QueueCaptureLog";
import { QueuePidFile } from "@voltis/modules/Queue/Supervisor/QueuePidFile";
import { QueueStatusFile } from "@voltis/modules/Queue/Supervisor/QueueStatusFile";
import { FailureCapture } from "@voltis/modules/Testing/Internal/Assertions/FailureCapture";
import { CapturedConsoleStreams } from "@voltis/modules/Testing/Internal/Console/CapturedConsoleStreams";

/**
 * `voltis queue:start` driven through `handle()` on the bootless tier, as
 * `server:start`'s command suite drives it: a captured ConsoleIo, a
 * CommandContext on a temp app root, and a hand-built Input.
 *
 * Only the paths that end before a supervisor is spawned are driven here:
 * the option refusals, which `queue:start` shares with `queue:work`
 * through `QueueWorkerOptionParser` and makes before anything is
 * spawned, the app-root check, and the launcher's refusals. A refusal
 * after a spawn would leave a supervisor that no worker was ever asked
 * for. Each case pins that nothing was spawned: the capture log is opened
 * only for a spawn, and a supervisor writes the lock and the status file
 * first, so none of the three exists after a refusal.
 */

type QueueStartValues = {
    readonly workers?: string;
    readonly connection?: string;
    readonly queue?: string;
    readonly maxJobs?: string;
    readonly maxSeconds?: string;
    readonly entry?: string;
    readonly dist?: boolean;
    readonly supervise?: boolean;
};

type CommandHarness = {
    readonly execute: () => Promise<number>;
    readonly stdout: () => string;
    readonly stderr: () => string;
};

/** The largest `--max-seconds` a timer can arm: the timer window, in whole seconds. */
const MAXIMUM_SECONDS: number = Math.floor(QueueValueDomain.MAXIMUM_TIMER_WINDOW_MS / 1000);

const EMPTY_CONNECTION_REFUSAL: string = "--connection must name a queue connection from config/queue.ts.";

let appRoot: string;

function createQueueStartHarness(values: QueueStartValues = {}): CommandHarness
{
    const captured = CapturedConsoleStreams.create();
    const io = new ConsoleIo({ verbosity: Verbosity.Normal, interactive: false, ansiMode: AnsiMode.Never }, captured.streams);
    const input = new Input({
        signature: QueueStartCommand.signature,
        values: {
            "workers": values.workers,
            "connection": values.connection,
            "queue": values.queue,
            "max-jobs": values.maxJobs,
            "max-seconds": values.maxSeconds,
            "entry": values.entry,
            "dist": values.dist ?? false,
            "supervise": values.supervise ?? false,
        },
    });
    const context = new CommandContext({
        commandName: "queue:start",
        basePath: appRoot,
        input: input,
        io: io,
        application: null,
        signalTrapRegistry: new SignalTrapRegistry(),
    });
    const command = new QueueStartCommand();

    // Mirrors ConsoleCommandInvoker.bindConsoleContext, which assigns the
    // protected io and context fields through a structural cast.
    const consoleFields = command as unknown as { io: ConsoleIo; context: CommandContext };

    consoleFields.context = context;
    consoleFields.io = io;

    return {
        execute: () => command.handle(input),
        stdout: () => captured.stdout(),
        stderr: () => captured.stderr(),
    };
}

async function writeAppFile(relativePath: string, contents: string): Promise<void>
{
    const absolutePath = joinPath(appRoot, relativePath);

    await mkdir(dirnamePath(absolutePath), { recursive: true });
    await writeFile(absolutePath, contents, "utf-8");
}

/**
 * The two markers the app-root check requires, and an entry that exits at
 * once if it is ever run, so a case that reached a spawn by mistake leaves
 * nothing running.
 */
async function makeVoltisAppRoot(): Promise<void>
{
    await writeAppFile("package.json", "{ \"name\": \"queue-start-fixture-app\" }\n");
    await writeAppFile("bootstrap/App.ts", "export {};\n");
    await writeAppFile("main.ts", "export {};\n");
}

/** Whether the start reached a spawn: the capture log is opened for one, and a supervisor writes the lock and the status file first. */
function anythingWasSpawned(): boolean
{
    return existsSync(new QueueCaptureLog(appRoot).path)
        || existsSync(new QueuePidFile(appRoot).path)
        || existsSync(new QueueStatusFile(appRoot).path);
}

/** Runs the command, which must fail as invalid input, and returns the failure. */
async function expectInvalidInput(harness: CommandHarness): Promise<CommandFailedError>
{
    const failure = await FailureCapture.rejection(harness.execute, CommandFailedError);

    expect(failure.exitCode).toBe(ExitCode.Invalid);

    return failure;
}

describe("QueueStartCommand", () =>
{
    beforeEach(async () =>
    {
        appRoot = await mkdtemp(joinPath(tmpdir(), "voltis-queue-start-"));
    });

    afterEach(async () =>
    {
        await rm(appRoot, { recursive: true, force: true });
    });

    describe("option refusals, exit 2 before anything is spawned", () =>
    {
        test.each([
            { option: "workers", values: { workers: "0" }, message: "--workers must be a whole number of at least 1, got '0'." },
            { option: "max-jobs", values: { maxJobs: "-3" }, message: "--max-jobs must be a whole number of at least 1, got '-3'." },
            {
                option: "max-seconds",
                values: { maxSeconds: String(MAXIMUM_SECONDS + 1) },
                message: `--max-seconds can be at most ${MAXIMUM_SECONDS} (about 24 days), the longest a timer can arm, got ${MAXIMUM_SECONDS + 1}.`,
            },
        ])("a bad --$option is refused with the rule queue:work applies, naming the option", async ({ values, message }) =>
        {
            await makeVoltisAppRoot();

            const failure = await expectInvalidInput(createQueueStartHarness(values));

            expect(failure.message).toBe(message);
            expect(anythingWasSpawned()).toBe(false);
        });

        test.each(["1.5", "1e3", "9007199254740993", "Infinity", "NaN", " 2", "\u0662"])(
            "a worker count of %p is not plain digits from 1 up to the largest safe integer, so it is refused",
            async (rawWorkers) =>
            {
                await makeVoltisAppRoot();

                const failure = await expectInvalidInput(createQueueStartHarness({ workers: rawWorkers }));

                expect(failure.message).toStartWith("--workers must be a whole number of at least 1, got '");
                expect(anythingWasSpawned()).toBe(false);
            }
        );

        test("the framework's own queue is refused in --queue, since every worker serves it already", async () =>
        {
            await makeVoltisAppRoot();

            const failure = await expectInvalidInput(createQueueStartHarness({ queue: "high,voltis" }));

            expect(failure.message).toStartWith("--queue takes queue names separated by commas, and 'voltis' ");
            expect(anythingWasSpawned()).toBe(false);
        });

        test("an empty name in --queue is refused, never read as every queue", async () =>
        {
            await makeVoltisAppRoot();

            const failure = await expectInvalidInput(createQueueStartHarness({ queue: "high,,low" }));

            expect(failure.message).toContain("The name is empty");
            expect(anythingWasSpawned()).toBe(false);
        });

        test("a refused value is sanitised in the message, so an escape typed into an option never reaches the terminal", async () =>
        {
            await makeVoltisAppRoot();

            const failure = await expectInvalidInput(createQueueStartHarness({ workers: "\x1B[2J5\x07" }));

            expect(failure.message).toBe("--workers must be a whole number of at least 1, got '[2J5'.");
        });

        test("an empty --connection is refused, never read as the default connection", async () =>
        {
            await makeVoltisAppRoot();

            const failure = await expectInvalidInput(createQueueStartHarness({ connection: "" }));

            expect(failure.message).toBe(EMPTY_CONNECTION_REFUSAL);
            expect(anythingWasSpawned()).toBe(false);
        });

        test.each([
            { label: "spaces", connection: "   " },
            { label: "a tab", connection: "\t" },
            { label: "a no-break space", connection: "\u00A0" },
            { label: "a line separator", connection: "\u2028" },
            { label: "a byte order mark", connection: "\uFEFF" },
        ])("a --connection of $label alone names no connection, so it is refused as empty", async ({ connection }) =>
        {
            await makeVoltisAppRoot();

            const failure = await expectInvalidInput(createQueueStartHarness({ connection: connection }));

            expect(failure.message).toBe(EMPTY_CONNECTION_REFUSAL);
            expect(anythingWasSpawned()).toBe(false);
        });

        // Regression: a --connection of invisible characters alone passed the
        // emptiness check, so queue:start spawned a supervisor whose every
        // worker failed as it booted, naming a connection the terminal showed
        // as nothing.
        test("regression: a --connection of a zero-width space alone is refused, the space written as an escape, before anything is spawned", async () =>
        {
            await makeVoltisAppRoot();

            const failure = await expectInvalidInput(createQueueStartHarness({ connection: "\u200B" }));

            expect(failure.message).toStartWith(
                "--connection takes the name of a queue connection from config/queue.ts, and '\\u{200B}' must be"
            );
            expect(failure.message).toContain("It holds U+200B, an invisible formatting character, at position 1.");
            expect(anythingWasSpawned()).toBe(false);
        });

        test("a bad option is refused with --supervise too, before the supervisor runs, so it never starts workers with it", async () =>
        {
            await makeVoltisAppRoot();

            const failure = await expectInvalidInput(createQueueStartHarness({ supervise: true, maxJobs: "0" }));

            expect(failure.message).toBe("--max-jobs must be a whole number of at least 1, got '0'.");
            expect(anythingWasSpawned()).toBe(false);
        });

        test("--entry and --dist together are contradictory input, refused before the entry is looked for", async () =>
        {
            await makeVoltisAppRoot();
            await writeAppFile("dist/main.compiled.js", "// a bundle that is never run\n");

            const failure = await expectInvalidInput(createQueueStartHarness({ entry: "main.ts", dist: true }));

            expect(failure.message).toBe("Pass either --entry or --dist, not both.");
            expect(anythingWasSpawned()).toBe(false);
        });
    });

    describe("refusals after the options are read, exit 1 before anything is spawned", () =>
    {
        test("a directory that is not a Voltis app is refused, naming it", async () =>
        {
            await writeAppFile("package.json", "{}\n");

            const failure = await FailureCapture.rejection(createQueueStartHarness().execute, NotAVoltisAppRootError);

            expect(failure.message).toContain(appRoot);
            expect(anythingWasSpawned()).toBe(false);
        });

        test("a missing entry is reported with the path looked for, after saying what was being started", async () =>
        {
            await makeVoltisAppRoot();

            const harness = createQueueStartHarness({ workers: "2", entry: "\x1B[2Jworker.ts" });
            const exitCode = await harness.execute();

            expect(exitCode).toBe(ExitCode.Failure);
            expect(harness.stdout()).toContain("Starting 2 queue worker(s) from '[2Jworker.ts'...");
            expect(harness.stderr()).toContain(`Entry file not found at '${joinPath(appRoot, "[2Jworker.ts")}'.`);
            expect(`${harness.stdout()}${harness.stderr()}`).not.toContain("\x1B");
            expect(anythingWasSpawned()).toBe(false);
        });

        test("--dist without a compiled bundle names the bundle and hints the build", async () =>
        {
            await makeVoltisAppRoot();

            const harness = createQueueStartHarness({ dist: true });
            const exitCode = await harness.execute();

            expect(exitCode).toBe(ExitCode.Failure);
            expect(harness.stderr()).toContain(
                `The compiled bundle was not found at '${joinPath(appRoot, "dist", "main.compiled.js")}'.`
            );
            expect(harness.stdout()).toContain("bun voltis build");
            expect(anythingWasSpawned()).toBe(false);
        });

        test("a lock naming a live process is a running supervisor: the start is refused naming its pid, and the lock is left as it was", async () =>
        {
            await makeVoltisAppRoot();

            // This test process is certainly alive, and the liveness check
            // sends it signal 0, which delivers nothing.
            new QueuePidFile(appRoot).write(process.pid);

            const harness = createQueueStartHarness();
            const exitCode = await harness.execute();

            expect(exitCode).toBe(ExitCode.Failure);
            expect(harness.stderr()).toContain(
                `Queue workers are already running from this directory (supervisor pid ${process.pid}).`
            );
            expect(new QueuePidFile(appRoot).read()).toBe(process.pid);
            expect(existsSync(new QueueCaptureLog(appRoot).path)).toBe(false);
        });
    });
});
