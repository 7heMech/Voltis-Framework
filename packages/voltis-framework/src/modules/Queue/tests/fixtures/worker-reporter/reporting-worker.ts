import { WorkerReporter } from "@voltis/modules/Queue/Supervisor/WorkerReporter";
import { ReporterProbeFiles } from "@voltis/modules/Queue/tests/fixtures/worker-reporter/ReporterProbeFiles";
import type {
    ReporterLogRecord,
    ReportingWorkerScenario,
} from "@voltis/modules/Queue/tests/fixtures/worker-reporter/ReporterProbeFiles";
import { flushTestLogger, installCapturingLogger } from "@voltis/modules/Testing/Internal/Logging/LoggingTestHelpers";

// A queue worker's side of its supervisor, started by WorkerReporter.test.ts
// with a scenario and a result directory as its arguments. It uses the real
// WorkerReporter over the real IPC channel its parent opened, logs through a
// capturing logger, and writes what happened to the result file. The
// scenarios are listed on ReportingWorkerScenario.

const scenario = process.argv[2] as ReportingWorkerScenario;
const resultDirectory = process.argv[3] ?? "";

// Exits with a code of its own when a wait never ends, so no run outlives
// its case. It also keeps the process alive while the `open` scenario waits
// for the SIGTERM that ends it.
setTimeout(() => process.exit(ReporterProbeFiles.GAVE_UP_WAITING_EXIT_CODE), ReporterProbeFiles.LONGEST_WAIT_MS);

const resultWritten = Promise.withResolvers<void>();

process.once("SIGTERM", () =>
{
    void resultWritten.promise.then(() => process.exit(0));
});

const { transport } = installCapturingLogger();
const reporter = WorkerReporter.forCurrentProcess();
const sendThroughTheChannel = process.send?.bind(process);
const closeTheChannel = process.disconnect?.bind(process);

let sendCallCount = 0;
let stopListenerCallCount = 0;
let stopListenerCallCountOnReturn: number | null = null;
let thrownMessage: string | null = null;

/** Puts `send` in place of `process.send`, counting each call the reporter makes. */
function replaceSend(send: (message: unknown) => boolean): void
{
    process.send = ((message: unknown): boolean =>
    {
        sendCallCount += 1;

        return send(message);
    }) as NonNullable<typeof process.send>;
}

function sendForReal(message: unknown): boolean
{
    if (sendThroughTheChannel === undefined)
    {
        throw new Error("This worker was started with no IPC channel to send through.");
    }

    return sendThroughTheChannel(message);
}

function closeChannelForReal(): void
{
    if (closeTheChannel === undefined)
    {
        throw new Error("This worker was started with no IPC channel to close.");
    }

    closeTheChannel();
}

function countStopListenerCall(): void
{
    stopListenerCallCount += 1;
}

/** Resolves once the channel's `disconnect` event has fired, through a listener of the scenario's own. */
function disconnectEventFired(): Promise<void>
{
    const disconnectHeard = Promise.withResolvers<void>();

    process.once("disconnect", () => disconnectHeard.resolve());

    return disconnectHeard.promise;
}

switch (scenario)
{
    case "open":
        replaceSend(sendForReal);
        reporter.reportReady(ReporterProbeFiles.REPORTED_STOP_BUDGET_MS);
        break;

    case "closed-before":
        closeChannelForReal();
        replaceSend(sendForReal);
        reporter.reportReady(ReporterProbeFiles.REPORTED_STOP_BUDGET_MS);
        break;

    case "send-throws-open":
        replaceSend(() =>
        {
            throw new Error("serialisation refused");
        });
        reporter.reportReady(ReporterProbeFiles.REPORTED_STOP_BUDGET_MS);
        break;

    case "closes-during-send":
        replaceSend(() =>
        {
            closeChannelForReal();

            throw new Error("channel closed");
        });
        reporter.reportReady(ReporterProbeFiles.REPORTED_STOP_BUDGET_MS);
        break;

    case "listener-after-close":
    {
        // The channel's `disconnect` event fires after this close, on a later
        // turn of the event loop, so a listener the reporter registered
        // instead of calling at once would run then, after the count is read.
        const eventFired = disconnectEventFired();

        closeChannelForReal();
        reporter.onSupervisorGone(countStopListenerCall);
        stopListenerCallCountOnReturn = stopListenerCallCount;
        await eventFired;
        break;
    }

    case "listener-twice":
    {
        reporter.onSupervisorGone(countStopListenerCall);

        try
        {
            reporter.onSupervisorGone(countStopListenerCall);
        }
        catch (secondListenerError)
        {
            thrownMessage = secondListenerError instanceof Error
                ? secondListenerError.message
                : String(secondListenerError);
        }

        const eventFired = disconnectEventFired();

        closeChannelForReal();
        await eventFired;
        break;
    }

    case "stop-listening":
    {
        reporter.onSupervisorGone(countStopListenerCall);
        reporter.stopListening();
        reporter.stopListening();

        const eventFired = disconnectEventFired();

        closeChannelForReal();
        await eventFired;
        break;
    }

    case "no-supervisor":
        reporter.onSupervisorGone(countStopListenerCall);
        stopListenerCallCountOnReturn = stopListenerCallCount;
        reporter.reportReady(ReporterProbeFiles.REPORTED_STOP_BUDGET_MS);
        reporter.stopListening();
        break;

    case "queue-work-order":
    {
        // As queue:work does: listen for the supervisor going before the
        // worker is ready, then report ready once it is. The test kills the
        // supervisor between the two, once this file says it may.
        const supervisorGone = Promise.withResolvers<void>();

        reporter.onSupervisorGone(() =>
        {
            countStopListenerCall();
            supervisorGone.resolve();
        });
        await Bun.write(ReporterProbeFiles.readyToLoseParentPath(resultDirectory), "");
        await supervisorGone.promise;
        replaceSend(sendForReal);
        reporter.reportReady(ReporterProbeFiles.REPORTED_STOP_BUDGET_MS);
        break;
    }

    default:
        throw new Error(`The reporting worker has no scenario named '${String(scenario)}'.`);
}

await flushTestLogger();

const records: ReporterLogRecord[] = transport.records().map((record) =>
{
    return {
        levelName: record.levelName,
        channel: record.channel,
        message: record.message,
        context: record.context as Record<string, unknown>,
    };
});

ReporterProbeFiles.writeResult(resultDirectory, {
    isSupervised: reporter.isSupervised,
    isConnectedAfterwards: process.connected,
    sendCallCount: sendCallCount,
    stopListenerCallCount: stopListenerCallCount,
    stopListenerCallCountOnReturn: stopListenerCallCountOnReturn,
    thrownMessage: thrownMessage,
    records: records,
});
resultWritten.resolve();

if (scenario !== "open")
{
    process.exit(0);
}
