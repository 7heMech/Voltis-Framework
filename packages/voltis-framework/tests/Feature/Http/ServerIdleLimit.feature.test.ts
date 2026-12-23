import { describe, expect, test } from "bun:test";
import { FailureCapture } from "#voltis/modules/Testing/Internal/Assertions/FailureCapture";
import type { FixtureOverrides } from "#voltis/modules/Testing/Internal/Fixtures/FixtureComposer";
import { slowTestsEnabled } from "#voltis/modules/Testing/Internal/SlowTestGate";
import { FeatureApp } from "../Support/FeatureApp";
import { FeatureFixtureComposer } from "../Support/FeatureFixtureComposer";
import { FeatureTestHarness } from "../Support/FeatureTestHarness";

/**
 * The server's idle limit, over a real socket: how long a connection may
 * carry nothing while a handler works before the server closes it. The
 * limit is 35 seconds, which the runtime counts in steps of four, so a
 * quiet connection is closed after 35 to 39 seconds.
 *
 * It is set to outlast the thirty seconds a page's `VoltisClient` waits
 * by default, so a call from a page always ends with the client's own
 * error first, and a request answered in time is never cut. Nothing else
 * pins the value, and the server has no setting that could shorten it
 * for a quick case, so both cases wait for real and run only under the
 * slow gate. The app is `minimal-app` with the `SlowAnswers` module of
 * the `server-idle-limit` fixture. That a streamed response is exempt
 * from the limit is pinned by the silent stream in
 * `ServerSentEvents.feature.test.ts`.
 */

// Each case waits more than thirty real seconds on purpose.
const slowTest = test.skipIf(slowTestsEnabled() === false);

const SLOW_ANSWERS_MODULE_FILES: readonly string[] = [
    "modules/SlowAnswers/SlowAnswersModule.ts",
    "modules/SlowAnswers/Application/Services/SlowWork.ts",
    "modules/SlowAnswers/Interface/Routes/slow-answers.routes.ts",
];

/** The earliest a quiet connection is closed, less a second's margin for the timers on both sides. */
const EARLIEST_CLOSE_MS = 35_000 - 1_000;

/** The latest a quiet connection is closed, plus a second's margin. */
const LATEST_CLOSE_MS = 39_000 + 1_000;

/** Composes `minimal-app` with the `SlowAnswers` module, and serves it on a port the OS picks. */
async function serveSlowAnswersApp(): Promise<FeatureApp>
{
    const overrides: FixtureOverrides = FeatureFixtureComposer.overridesAtTheirPaths("server-idle-limit", SLOW_ANSWERS_MODULE_FILES);

    return await FeatureApp.serve(await FeatureFixtureComposer.compose("minimal-app", overrides));
}

describe("the server's idle limit (feature)", () =>
{
    FeatureTestHarness.installIsolation();

    slowTest("a handler that answers after 31 quiet seconds is answered, so a page's client, which gives up at 30, always ends a call before the server can cut it", async () =>
    {
        const app = await serveSlowAnswersApp();
        const sentAtMs = performance.now();

        const answered = await app.fetch("/slow/answer-after-31-seconds");
        const answeredAfterMs = performance.now() - sentAtMs;

        expect(answered.status).toBe(200);
        expect(await answered.json()).toEqual({ work: "ran-its-full-length" });
        expect(answeredAfterMs).toBeGreaterThanOrEqual(31_000);
    }, 45_000);

    slowTest("a handler that takes 40 seconds has its connection closed with no answer between 35 and 39 seconds", async () =>
    {
        const app = await serveSlowAnswersApp();
        const sentAtMs = performance.now();

        const failure = await FailureCapture.rejection(async () => await app.fetch("/slow/answer-after-40-seconds"), TypeError);
        const closedAfterMs = performance.now() - sentAtMs;

        // fetch() rejects only when no response's head arrived, so the
        // client was sent no answer, and saw only the socket close.
        expect(Reflect.get(failure, "code")).toBe("ECONNRESET");
        expect(closedAfterMs).toBeGreaterThanOrEqual(EARLIEST_CLOSE_MS);
        expect(closedAfterMs).toBeLessThanOrEqual(LATEST_CLOSE_MS);
    }, 50_000);
});
