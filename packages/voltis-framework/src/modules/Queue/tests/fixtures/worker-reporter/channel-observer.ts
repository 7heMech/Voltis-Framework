import { ReporterProbeFiles } from "@voltis/modules/Queue/tests/fixtures/worker-reporter/ReporterProbeFiles";
import type { ChannelObserverScenario } from "@voltis/modules/Queue/tests/fixtures/worker-reporter/ReporterProbeFiles";
import { waitUntil } from "@voltis/modules/Testing/Internal/Database/LiveTestSupport";

// Watches Bun's own IPC channel, with no framework code on it, for the
// facts WorkerReporter rests on. Started by WorkerReporter.test.ts with a
// scenario and a result directory as its arguments, either directly or
// under dying-supervisor.ts, whose death closes the channel. It never sends
// before its channel closes: a send would itself make Bun look at the
// channel, which is not what a worker that has not reported yet does. The
// scenarios are listed on ChannelObserverScenario.

const scenario = process.argv[2] as ChannelObserverScenario;
const resultDirectory = process.argv[3] ?? "";

/**
 * How long the observer keeps reading `process.connected`, with no
 * `disconnect` listener, after its parent died. With a listener, Bun
 * notices within a few milliseconds, so a window many times that long
 * shows it does not notice without one.
 */
const OBSERVATION_WINDOW_MS = 200;
const READING_INTERVAL_MS = 10;

setTimeout(() => process.exit(ReporterProbeFiles.GAVE_UP_WAITING_EXIT_CODE), ReporterProbeFiles.LONGEST_WAIT_MS);

const connectedReadings: boolean[] = [];
const disconnectHeard = Promise.withResolvers<void>();

let heardDisconnect = false;
let isConnectedAfterDisconnect = true;

function listenForDisconnect(): void
{
    process.once("disconnect", () =>
    {
        heardDisconnect = true;
        isConnectedAfterDisconnect = process.connected;
        disconnectHeard.resolve();
    });
}

/** Tells the test it may kill this process's parent, then waits until the parent has died. */
async function loseParent(): Promise<void>
{
    const parentPid = process.ppid;

    await Bun.write(ReporterProbeFiles.readyToLoseParentPath(resultDirectory), "");
    await waitUntil(
        () => process.ppid !== parentPid,
        "the channel observer's parent died",
        ReporterProbeFiles.LONGEST_WAIT_MS
    );
}

switch (scenario)
{
    case "parent-killed-with-listener":
        listenForDisconnect();
        await loseParent();
        await disconnectHeard.promise;
        connectedReadings.push(process.connected);
        break;

    case "parent-killed-without-listener":
    {
        await loseParent();

        const windowEndsAtMs = performance.now() + OBSERVATION_WINDOW_MS;

        while (performance.now() < windowEndsAtMs)
        {
            connectedReadings.push(process.connected);
            await Bun.sleep(READING_INTERVAL_MS);
        }

        listenForDisconnect();
        await disconnectHeard.promise;
        break;
    }

    case "closed-by-the-child":
        listenForDisconnect();
        process.disconnect?.();
        connectedReadings.push(process.connected);
        await disconnectHeard.promise;
        break;

    default:
        throw new Error(`The channel observer has no scenario named '${String(scenario)}'.`);
}

let sendResult: boolean | null = null;
let sendErrorMessage: string | null = null;

try
{
    sendResult = process.send?.({ type: "ready", stopBudgetMs: ReporterProbeFiles.REPORTED_STOP_BUDGET_MS }) ?? null;
}
catch (sendError)
{
    sendErrorMessage = sendError instanceof Error ? sendError.message : String(sendError);
}

// One turn of the event loop, so an error event the send raised for later,
// as Node raises one on the next tick, would end this process here, before
// it writes its result.
await new Promise<void>((resolve) => setTimeout(resolve, 0));

ReporterProbeFiles.writeResult(resultDirectory, {
    connectedReadings: connectedReadings,
    heardDisconnect: heardDisconnect,
    isConnectedAfterDisconnect: isConnectedAfterDisconnect,
    sendResult: sendResult,
    sendErrorMessage: sendErrorMessage,
});
process.exit(0);
