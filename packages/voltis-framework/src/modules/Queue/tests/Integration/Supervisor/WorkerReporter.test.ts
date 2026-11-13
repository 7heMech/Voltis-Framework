import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join as joinPath } from "node:path";
import { fileURLToPath } from "node:url";

import type { Subprocess } from "bun";

import { WorkerMessageProtocol } from "@voltis/modules/Queue/Supervisor/WorkerMessageProtocol";
import { WorkerSpawner } from "@voltis/modules/Queue/Supervisor/WorkerSpawner";
import type { SpawnedWorkerProcess, WorkerProcessExit } from "@voltis/modules/Queue/Supervisor/WorkerSpawner";
import { ReporterProbeFiles } from "@voltis/modules/Queue/tests/fixtures/worker-reporter/ReporterProbeFiles";
import type {
    ChannelObserverResult,
    ChannelObserverScenario,
    ReporterLogRecord,
    ReportingWorkerResult,
    ReportingWorkerScenario,
} from "@voltis/modules/Queue/tests/fixtures/worker-reporter/ReporterProbeFiles";
import { waitUntil } from "@voltis/modules/Testing/Internal/Database/LiveTestSupport";
import { PromiseSettlement } from "@voltis/modules/Utilities/PromiseSettlement/PromiseSettlement";

/**
 * `WorkerReporter` is a worker's side of its supervisor: it tells the
 * supervisor, over the IPC channel the supervisor opened, that the worker
 * is taking jobs, and it hears the channel close when the supervisor has
 * gone. Whether that channel is open is Bun's own state, which only a real
 * parent and child have, so every case here runs real processes: the
 * scripts in `fixtures/worker-reporter/`, started through the real
 * `WorkerSpawner` the supervisor starts its workers with, so each gets the
 * channel and the JSON serialisation a worker gets.
 *
 * The ready report matters because `queue:start` waits for one from every
 * worker: a report lost with nothing logged leaves a slot `starting` and a
 * start that times out with nothing in the logs to say why. So each way the
 * report can go is pinned by its own log line and level: an open channel
 * logs nothing; a closed channel, before the send or during it, is the
 * supervisor having gone, logged at info; a send that fails with the
 * channel still open is logged at error, with its consequence.
 *
 * The reporter rests on facts about Bun 1.4.2's IPC channel, which the
 * block on those facts pins on their own, with no framework code involved,
 * so a Bun upgrade that changes one fails a case here rather than silently
 * changing what a worker does when its supervisor is killed.
 */

const REPORTING_WORKER_PATH = fixturePath("reporting-worker.ts");
const CHANNEL_OBSERVER_PATH = fixturePath("channel-observer.ts");
const DYING_SUPERVISOR_PATH = fixturePath("dying-supervisor.ts");

/** How long a case waits for a child to do anything, below the case's own timeout. */
const CHILD_WAIT_MS = 4_000;
const CASE_TIMEOUT_MS = 10_000;

const SUPERVISOR_GONE_PHRASE = "because the supervisor has gone: the channel to it is closed";

/** What the test's end of the channel heard from a script it started through the real `WorkerSpawner`. */
type SpawnedScript = {
    readonly process: SpawnedWorkerProcess;
    readonly messages: unknown[];
    readonly exits: WorkerProcessExit[];
};

let resultDirectory: string = "";
const spawnedScripts: SpawnedScript[] = [];
const spawnedSubprocesses: Subprocess[] = [];

function fixturePath(fileName: string): string
{
    return fileURLToPath(new URL(`../../fixtures/worker-reporter/${fileName}`, import.meta.url));
}

/** The environment a script needs to run `bun` at all, so nothing in the runner's own reaches it. */
function minimalEnvironment(): Record<string, string>
{
    const environment: Record<string, string> = {};

    for (const variableName of ["PATH", "HOME", "TMPDIR"])
    {
        const inheritedValue = Bun.env[variableName];

        if (inheritedValue !== undefined)
        {
            environment[variableName] = inheritedValue;
        }
    }

    return environment;
}

/** Starts a fixture script as the supervisor starts a worker, with an IPC channel to this process. */
function startThroughWorkerSpawner(scriptPath: string, scenario: ReportingWorkerScenario | ChannelObserverScenario): SpawnedScript
{
    const messages: unknown[] = [];
    const exits: WorkerProcessExit[] = [];
    const spawnedProcess = new WorkerSpawner().spawn({
        argumentVector: [process.execPath, scriptPath, scenario, resultDirectory],
        workingDirectory: resultDirectory,
        onMessage: (message) =>
        {
            messages.push(message);
        },
        onExit: (exit) =>
        {
            exits.push(exit);
        },
    });
    const spawnedScript: SpawnedScript = { process: spawnedProcess, messages: messages, exits: exits };

    spawnedScripts.push(spawnedScript);

    return spawnedScript;
}

/** Waits, bounded, for a script started through the spawner to exit, and hands back how it ended. */
async function exitOf(spawnedScript: SpawnedScript): Promise<WorkerProcessExit>
{
    const hasExited = await PromiseSettlement.settledWithin(spawnedScript.process.exited, CHILD_WAIT_MS);

    if (hasExited === false)
    {
        throw new Error(`The script with pid ${spawnedScript.process.pid} did not exit within ${CHILD_WAIT_MS} ms.`);
    }

    const [exit] = spawnedScript.exits;

    if (exit === undefined)
    {
        throw new Error(`The script with pid ${spawnedScript.process.pid} exited, but onExit never heard it.`);
    }

    return exit;
}

/** Runs a reporting worker that ends by itself, through the spawner, and hands back what it reported. */
async function runReportingWorker(scenario: ReportingWorkerScenario): Promise<{
    readonly result: ReportingWorkerResult;
    readonly messages: readonly unknown[];
    readonly exit: WorkerProcessExit;
}>
{
    const spawnedScript = startThroughWorkerSpawner(REPORTING_WORKER_PATH, scenario);
    const exit = await exitOf(spawnedScript);

    return {
        result: ReporterProbeFiles.readResult<ReportingWorkerResult>(resultDirectory),
        messages: spawnedScript.messages,
        exit: exit,
    };
}

/**
 * Runs a script under `dying-supervisor.ts`, SIGKILLs that supervisor once
 * the script says it may, and waits for the script's result. The script's
 * channel closes because the process at its other end died, as a worker's
 * does when its supervisor is killed.
 */
async function runUnderKilledSupervisor<ResultType extends ReportingWorkerResult | ChannelObserverResult>(
    scriptPath: string,
    scenario: ReportingWorkerScenario | ChannelObserverScenario
): Promise<ResultType>
{
    const supervisor = Bun.spawn({
        cmd: [process.execPath, DYING_SUPERVISOR_PATH, scriptPath, scenario, resultDirectory],
        cwd: resultDirectory,
        env: minimalEnvironment(),
        stdin: "ignore",
        stdout: "inherit",
        stderr: "inherit",
    });

    spawnedSubprocesses.push(supervisor);

    await waitUntil(
        () => existsSync(ReporterProbeFiles.readyToLoseParentPath(resultDirectory))
            && existsSync(ReporterProbeFiles.childPidPath(resultDirectory)),
        "the script under the dying supervisor was ready for the supervisor to be killed",
        CHILD_WAIT_MS
    );
    supervisor.kill("SIGKILL");
    await supervisor.exited;
    await waitUntil(
        () => existsSync(ReporterProbeFiles.resultPath(resultDirectory)),
        "the script under the killed supervisor wrote its result",
        CHILD_WAIT_MS
    );

    return ReporterProbeFiles.readResult<ResultType>(resultDirectory);
}

/** The one record a reporting worker logged, failing the case when it logged none or several. */
function onlyRecordOf(result: ReportingWorkerResult): ReporterLogRecord
{
    expect(result.records).toHaveLength(1);

    return result.records[0]!;
}

/**
 * Ends the script `dying-supervisor.ts` started, which this process never
 * started itself and so can only reach by the pid the supervisor recorded.
 * A script that has already exited, as each does when its case passes,
 * answers ESRCH, which leaves nothing to end.
 */
function killScriptUnderKilledSupervisor(): void
{
    const childPidPath = ReporterProbeFiles.childPidPath(resultDirectory);

    if (existsSync(childPidPath) === false)
    {
        return;
    }

    const childPid = Number(readFileSync(childPidPath, "utf-8").trim());

    try
    {
        process.kill(childPid, "SIGKILL");
    }
    catch (killError)
    {
        if ((killError as NodeJS.ErrnoException).code !== "ESRCH")
        {
            throw killError;
        }
    }
}

beforeEach(() =>
{
    resultDirectory = mkdtempSync(joinPath(tmpdir(), "voltis-worker-reporter-"));
});

afterEach(async () =>
{
    for (const spawnedScript of spawnedScripts)
    {
        spawnedScript.process.signal("SIGKILL");
        await PromiseSettlement.settledWithin(spawnedScript.process.exited, CHILD_WAIT_MS);
    }

    for (const subprocess of spawnedSubprocesses)
    {
        subprocess.kill("SIGKILL");
        await PromiseSettlement.settledWithin(subprocess.exited, CHILD_WAIT_MS);
    }

    killScriptUnderKilledSupervisor();
    spawnedScripts.length = 0;
    spawnedSubprocesses.length = 0;
    rmSync(resultDirectory, { recursive: true, force: true });
});

describe("WorkerReporter.reportReady() tells the supervisor the worker is taking jobs, or says why it could not", () =>
{
    test("an open channel delivers { type: \"ready\", stopBudgetMs } to the supervisor's end, and the worker logs nothing", async () =>
    {
        const spawnedScript = startThroughWorkerSpawner(REPORTING_WORKER_PATH, "open");

        await waitUntil(() => spawnedScript.messages.length > 0, "the supervisor's end heard the ready report", CHILD_WAIT_MS);
        spawnedScript.process.signal("SIGTERM");

        const exit = await exitOf(spawnedScript);
        const result = ReporterProbeFiles.readResult<ReportingWorkerResult>(resultDirectory);

        expect(spawnedScript.messages).toEqual([{ type: "ready", stopBudgetMs: ReporterProbeFiles.REPORTED_STOP_BUDGET_MS }]);
        // The supervisor acts only on what the protocol rebuilds from a
        // message, so the report must read back whole at its end.
        expect(WorkerMessageProtocol.read(spawnedScript.messages[0])).toEqual({
            type: "ready",
            stopBudgetMs: ReporterProbeFiles.REPORTED_STOP_BUDGET_MS,
        });
        expect(result.isSupervised).toBe(true);
        expect(result.sendCallCount).toBe(1);
        expect(result.isConnectedAfterwards).toBe(true);
        expect(result.records).toEqual([]);
        // The worker's SIGTERM handler exits 0 once its result is written,
        // so the signal reached it through the spawner.
        expect(exit).toEqual({ code: 0, signal: null });
    }, CASE_TIMEOUT_MS);

    test("a channel already closed sends nothing, and logs at info that the supervisor has gone, with no reason", async () =>
    {
        const { result, messages } = await runReportingWorker("closed-before");
        const record = onlyRecordOf(result);

        // Nothing is sent at all: a send on a closed channel returns false
        // without throwing, so a send attempted anyway would log nothing.
        expect(result.sendCallCount).toBe(0);
        expect(messages).toEqual([]);
        expect(record.levelName).toBe("INFO");
        expect(record.channel).toBe("Queue");
        expect(record.message).toContain(SUPERVISOR_GONE_PHRASE);
        // Nothing failed, so there is no reason to give.
        expect(record.context).toEqual({});
    }, CASE_TIMEOUT_MS);

    test("a send that throws while the channel is still open logs at error, naming the open channel, the send's error and the consequence", async () =>
    {
        const { result, messages } = await runReportingWorker("send-throws-open");
        const record = onlyRecordOf(result);

        expect(result.sendCallCount).toBe(1);
        expect(result.isConnectedAfterwards).toBe(true);
        expect(messages).toEqual([]);
        expect(record.levelName).toBe("ERROR");
        expect(record.channel).toBe("Queue");
        expect(record.message).toContain("though the channel to the supervisor is open");
        // The consequence an operator needs to act on: the slot stays
        // starting, and the start waiting for it fails.
        expect(record.message).toContain("The supervisor keeps counting this worker as starting");
        expect(record.message).toContain("so a `queue:start` waiting for it times out");
        expect(record.context).toEqual({ reason: "serialisation refused" });
    }, CASE_TIMEOUT_MS);

    test("a channel that closes during the send is the supervisor having gone: the info line, with the send's error as its reason", async () =>
    {
        const { result, messages } = await runReportingWorker("closes-during-send");
        const record = onlyRecordOf(result);

        // The channel state is read again after the send, not reused from
        // before it, which is how this case tells a closing channel from a
        // failing one.
        expect(result.sendCallCount).toBe(1);
        expect(result.isConnectedAfterwards).toBe(false);
        expect(messages).toEqual([]);
        expect(record.levelName).toBe("INFO");
        expect(record.message).toContain(SUPERVISOR_GONE_PHRASE);
        expect(record.context).toEqual({ reason: "channel closed" });
    }, CASE_TIMEOUT_MS);

    test("in queue:work's order, listening first, the supervisor SIGKILLed, then the report: the stop listener runs once and the info line is logged", async () =>
    {
        const result = await runUnderKilledSupervisor<ReportingWorkerResult>(REPORTING_WORKER_PATH, "queue-work-order");
        const record = onlyRecordOf(result);

        expect(result.stopListenerCallCount).toBe(1);
        expect(result.sendCallCount).toBe(0);
        expect(result.isConnectedAfterwards).toBe(false);
        expect(record.levelName).toBe("INFO");
        expect(record.message).toContain(SUPERVISOR_GONE_PHRASE);
        expect(record.context).toEqual({});
    }, CASE_TIMEOUT_MS);
});

describe("WorkerReporter.onSupervisorGone() and stopListening() hear the supervisor going once, or not at all", () =>
{
    test("a worker started with no IPC channel has no supervisor: it reports nothing, logs nothing, and its stop listener never runs", async () =>
    {
        // A plain `queue:work` from a terminal has no channel, and its
        // `process.connected` is false: read as a supervisor that had gone,
        // it would stop the worker at once.
        const subprocess = Bun.spawn({
            cmd: [process.execPath, REPORTING_WORKER_PATH, "no-supervisor", resultDirectory],
            cwd: resultDirectory,
            env: minimalEnvironment(),
            stdin: "ignore",
            stdout: "inherit",
            stderr: "inherit",
        });

        spawnedSubprocesses.push(subprocess);

        expect(await PromiseSettlement.settledWithin(subprocess.exited, CHILD_WAIT_MS)).toBe(true);
        expect(subprocess.exitCode).toBe(0);

        const result = ReporterProbeFiles.readResult<ReportingWorkerResult>(resultDirectory);

        expect(result.isSupervised).toBe(false);
        expect(result.stopListenerCallCountOnReturn).toBe(0);
        expect(result.stopListenerCallCount).toBe(0);
        expect(result.records).toEqual([]);
    }, CASE_TIMEOUT_MS);

    test("listening after the channel closed calls the listener before onSupervisorGone() returns, and never again when the closing event fires", async () =>
    {
        // The `disconnect` event of a channel closed earlier will not fire
        // for a listener added after it, so waiting for it would leave a
        // worker whose supervisor died while it booted running forever.
        const { result } = await runReportingWorker("listener-after-close");

        expect(result.stopListenerCallCountOnReturn).toBe(1);
        expect(result.stopListenerCallCount).toBe(1);
        expect(result.records).toEqual([]);
    }, CASE_TIMEOUT_MS);

    test("a second onSupervisorGone() throws, and only the first listener runs when the channel closes", async () =>
    {
        const { result } = await runReportingWorker("listener-twice");

        expect(result.thrownMessage).toBe("A worker reporter listens for its supervisor going once.");
        expect(result.stopListenerCallCount).toBe(1);
    }, CASE_TIMEOUT_MS);

    test("stopListening() removes the listener, so the channel closing stops nothing, and a second call does nothing", async () =>
    {
        // The worker stops listening once its run has ended: a supervisor
        // going after that must not stop a worker that is already stopping.
        const { result, exit } = await runReportingWorker("stop-listening");

        expect(result.stopListenerCallCount).toBe(0);
        expect(result.thrownMessage).toBeNull();
        expect(exit).toEqual({ code: 0, signal: null });
    }, CASE_TIMEOUT_MS);
});

describe("WorkerSpawner, the supervisor's end of the channel, hands back an exit only once onExit has heard it", () =>
{
    test("by the time the spawned worker's exited promise settles, onExit has recorded the exit", async () =>
    {
        // The supervisor removes its files once every worker's exited has
        // settled, and writes the status from onExit, so an exit heard after
        // that recreated the status file of a supervisor that had stopped.
        const spawnedScript = startThroughWorkerSpawner(REPORTING_WORKER_PATH, "closed-before");

        expect(await PromiseSettlement.settledWithin(spawnedScript.process.exited, CHILD_WAIT_MS)).toBe(true);
        expect(spawnedScript.exits).toEqual([{ code: 0, signal: null }]);
    }, CASE_TIMEOUT_MS);
});

describe("The Bun 1.4.2 IPC facts the reporter rests on", () =>
{
    test("process.connected turns false when the parent is killed, while a disconnect listener is registered", async () =>
    {
        const result = await runUnderKilledSupervisor<ChannelObserverResult>(
            CHANNEL_OBSERVER_PATH,
            "parent-killed-with-listener"
        );

        expect(result.heardDisconnect).toBe(true);
        expect(result.isConnectedAfterDisconnect).toBe(false);
        expect(result.connectedReadings).toEqual([false]);
    }, CASE_TIMEOUT_MS);

    test("without a disconnect listener, process.connected stays true after the parent is killed, until a listener is registered", async () =>
    {
        // Why queue:work registers onSupervisorGone() before the worker
        // reports ready: without a listener, a worker whose supervisor was
        // killed reads its channel as open.
        const result = await runUnderKilledSupervisor<ChannelObserverResult>(
            CHANNEL_OBSERVER_PATH,
            "parent-killed-without-listener"
        );

        expect(result.connectedReadings.length).toBeGreaterThanOrEqual(5);
        expect(result.connectedReadings.every((isConnected) => isConnected)).toBe(true);
        // The channel had closed all along: a listener registered late hears
        // it at once.
        expect(result.heardDisconnect).toBe(true);
        expect(result.isConnectedAfterDisconnect).toBe(false);
    }, CASE_TIMEOUT_MS);

    test("process.send() on a channel closed by the parent's death returns false rather than throwing", async () =>
    {
        const result = await runUnderKilledSupervisor<ChannelObserverResult>(
            CHANNEL_OBSERVER_PATH,
            "parent-killed-with-listener"
        );

        expect(result.sendResult).toBe(false);
        expect(result.sendErrorMessage).toBeNull();
    }, CASE_TIMEOUT_MS);

    test("process.disconnect() closes the channel at once, and process.send() after it returns false, throwing nothing and raising no error event", async () =>
    {
        // Node raises an error event for such a send on the next tick, which
        // would end a process with no listener for it. The observer waits a
        // turn of the event loop before it writes its result and exits 0.
        const spawnedScript = startThroughWorkerSpawner(CHANNEL_OBSERVER_PATH, "closed-by-the-child");
        const exit = await exitOf(spawnedScript);
        const result = ReporterProbeFiles.readResult<ChannelObserverResult>(resultDirectory);

        expect(result.connectedReadings).toEqual([false]);
        expect(result.heardDisconnect).toBe(true);
        expect(result.sendResult).toBe(false);
        expect(result.sendErrorMessage).toBeNull();
        expect(spawnedScript.messages).toEqual([]);
        expect(exit).toEqual({ code: 0, signal: null });
    }, CASE_TIMEOUT_MS);

    test("Bun settles a subprocess's own exited promise before it calls onExit, which is why WorkerSpawner waits for onExit", async () =>
    {
        let hasHeardExit = false;
        const subprocess = Bun.spawn({
            cmd: [process.execPath, "-e", "process.exit(0)"],
            env: minimalEnvironment(),
            stdin: "ignore",
            stdout: "ignore",
            stderr: "inherit",
            onExit: () =>
            {
                hasHeardExit = true;
            },
        });

        spawnedSubprocesses.push(subprocess);
        await subprocess.exited;

        expect(hasHeardExit).toBe(false);
    }, CASE_TIMEOUT_MS);
});
