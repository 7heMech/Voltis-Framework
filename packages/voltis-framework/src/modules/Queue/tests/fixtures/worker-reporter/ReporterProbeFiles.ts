import { readFileSync, renameSync, writeFileSync } from "node:fs";
import { join as joinPath } from "node:path";

/**
 * What `reporting-worker.ts` does with its real `WorkerReporter`, one
 * scenario per run:
 *
 * - `open`: reports ready over an open channel, then waits for SIGTERM.
 * - `closed-before`: closes the channel itself, then reports ready.
 * - `send-throws-open`: reports ready through a send that throws while
 *   the channel stays open.
 * - `closes-during-send`: reports ready through a send that closes the
 *   channel, then throws.
 * - `listener-after-close`: closes the channel, then listens for the
 *   supervisor going.
 * - `listener-twice`: listens for the supervisor going twice.
 * - `stop-listening`: listens, stops listening twice, then closes the
 *   channel.
 * - `no-supervisor`: run with no IPC channel, listens and reports ready.
 * - `queue-work-order`: run under `dying-supervisor.ts`, listens as
 *   `queue:work` does, waits for the supervisor to be killed, then
 *   reports ready.
 */
export type ReportingWorkerScenario =
    | "open"
    | "closed-before"
    | "send-throws-open"
    | "closes-during-send"
    | "listener-after-close"
    | "listener-twice"
    | "stop-listening"
    | "no-supervisor"
    | "queue-work-order";

/**
 * What `channel-observer.ts` watches of Bun's own IPC channel, with no
 * framework code involved:
 *
 * - `parent-killed-with-listener`: a `disconnect` listener is registered
 *   before its parent is killed.
 * - `parent-killed-without-listener`: none is registered until a while
 *   after its parent is killed.
 * - `closed-by-the-child`: the child closes the channel itself.
 */
export type ChannelObserverScenario =
    | "parent-killed-with-listener"
    | "parent-killed-without-listener"
    | "closed-by-the-child";

/** One record the reporting worker's capturing logger received. */
export type ReporterLogRecord = {
    readonly levelName: string;
    readonly channel: string;
    readonly message: string;
    readonly context: Readonly<Record<string, unknown>>;
};

/** What a reporting worker wrote to its result file. */
export type ReportingWorkerResult = {
    readonly isSupervised: boolean;

    /** `process.connected` once the scenario has run. */
    readonly isConnectedAfterwards: boolean;

    /** How many times the reporter called `process.send()`. */
    readonly sendCallCount: number;

    /** How many times the listener given to `onSupervisorGone()` ran, by the end of the scenario. */
    readonly stopListenerCallCount: number;

    /**
     * How many times it had run as `onSupervisorGone()` returned, or `null`
     * when the scenario does not read it then.
     */
    readonly stopListenerCallCountOnReturn: number | null;

    /** What a call the scenario expected to throw threw, or `null` when nothing threw. */
    readonly thrownMessage: string | null;

    /** Every record logged while the scenario ran, in order, on any channel. */
    readonly records: readonly ReporterLogRecord[];
};

/** What a channel observer wrote to its result file. */
export type ChannelObserverResult = {
    /** Every reading of `process.connected` the scenario took after its channel closed, in order. */
    readonly connectedReadings: readonly boolean[];

    /** Whether the `disconnect` event fired. */
    readonly heardDisconnect: boolean;

    /** `process.connected` once the `disconnect` event had fired. */
    readonly isConnectedAfterDisconnect: boolean;

    /** What `process.send()` returned on the closed channel, or `null` when it threw. */
    readonly sendResult: boolean | null;

    /** What `process.send()` threw on the closed channel, or `null` when it returned. */
    readonly sendErrorMessage: string | null;
};

/**
 * Where the scripts in this fixture and `WorkerReporter.test.ts` meet: a
 * directory the test creates for each case, passed to each script as an
 * argument, so no script depends on where the test runs from.
 */
export class ReporterProbeFiles
{
    public static readonly displayName: string = "ReporterProbeFiles";

    /** The exit code a script uses when a wait it expected to end never did. */
    public static readonly GAVE_UP_WAITING_EXIT_CODE: number = 3;

    /** How long a script waits for anything before it gives up, so none outlives its case. */
    public static readonly LONGEST_WAIT_MS: number = 5_000;

    /** The stop budget a reporting worker reports, in milliseconds. */
    public static readonly REPORTED_STOP_BUDGET_MS: number = 1_234;

    /** The result a script writes once its scenario has run. */
    public static resultPath(resultDirectory: string): string
    {
        return joinPath(resultDirectory, "result.json");
    }

    /**
     * Writes a script's result through a temporary file and a rename, so
     * the test, which polls for the file, never reads half of it.
     */
    public static writeResult(resultDirectory: string, result: ReportingWorkerResult | ChannelObserverResult): void
    {
        const resultPath = ReporterProbeFiles.resultPath(resultDirectory);

        writeFileSync(`${resultPath}.tmp`, JSON.stringify(result), "utf-8");
        renameSync(`${resultPath}.tmp`, resultPath);
    }

    /** The result a script wrote. Throws when it has written none. */
    public static readResult<ResultType extends ReportingWorkerResult | ChannelObserverResult>(
        resultDirectory: string
    ): ResultType
    {
        return JSON.parse(readFileSync(ReporterProbeFiles.resultPath(resultDirectory), "utf-8")) as ResultType;
    }

    /**
     * Written by a script under `dying-supervisor.ts` once it is ready for
     * its parent to be killed, so the test kills it then, not after a guess.
     */
    public static readyToLoseParentPath(resultDirectory: string): string
    {
        return joinPath(resultDirectory, "ready-to-lose-parent");
    }

    /** The pid of the script `dying-supervisor.ts` started, for the test's teardown. */
    public static childPidPath(resultDirectory: string): string
    {
        return joinPath(resultDirectory, "child.pid");
    }
}
