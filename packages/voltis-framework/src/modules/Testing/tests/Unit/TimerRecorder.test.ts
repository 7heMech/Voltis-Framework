import { afterEach, describe, expect, test } from "bun:test";

import { FailureCapture } from "#voltis/modules/Testing/Internal/Assertions/FailureCapture";
import { TimerRecorder } from "#voltis/modules/Testing/Internal/Timers/TimerRecorder";

/**
 * `TimerRecorder` lets a suite see the timers code arms through the
 * global `setTimeout`, without changing how they behave unless asked: a
 * suite counts them, reads their delays and whether they hold the
 * process open, and can arm a long timer short so it sees it fire. What
 * must hold is that each timer is armed for real, that the globals come
 * back exactly as they were, and that two recorders never stack.
 */

let installedRecorder: TimerRecorder | null = null;

function install(options?: Parameters<typeof TimerRecorder.install>[0]): TimerRecorder
{
    installedRecorder = TimerRecorder.install(options);

    return installedRecorder;
}

afterEach(() =>
{
    installedRecorder?.restore();
    installedRecorder = null;
});

describe("TimerRecorder.install()", () =>
{
    test("records each timer armed, in order, with the delay asked for, and arms it for real, its arguments passed through", async () =>
    {
        const recorder = install();
        const fired = Promise.withResolvers<readonly unknown[]>();

        setTimeout((...callbackArguments: unknown[]) => fired.resolve(callbackArguments), 5, "first", 2);
        setTimeout(() => undefined, 40);

        expect(await fired.promise).toEqual(["first", 2]);
        expect(recorder.timersArmed().map((timer) => [timer.requestedDelayMs, timer.armedDelayMs])).toEqual([[5, 5], [40, 40]]);
        expect(recorder.timersArmedFor(40)).toHaveLength(1);
        expect(recorder.timersArmedFor(41)).toEqual([]);
    });

    test("records a timer armed with no delay as asking for zero", () =>
    {
        const recorder = install();

        setTimeout(() => undefined);

        expect(recorder.timersArmed()[0]?.requestedDelayMs).toBe(0);
    });

    test("arms a timer asking for a shortened delay with the shorter one, recording both", async () =>
    {
        const recorder = install({ shortenedDelays: new Map([[60_000, 5]]) });
        const fired = Promise.withResolvers<void>();
        const startedAt = performance.now();

        setTimeout(() => fired.resolve(), 60_000);
        await fired.promise;

        expect(performance.now() - startedAt).toBeLessThan(1_000);
        expect(recorder.timersArmedFor(60_000).map((timer) => timer.armedDelayMs)).toEqual([5]);
    });

    test("hands back the real timer, so a suite reads whether the code let go of it", () =>
    {
        const recorder = install();

        setTimeout(() => undefined, 30).unref();
        setTimeout(() => undefined, 31);

        const [unreferenced, referenced] = recorder.timersArmed();

        expect(unreferenced?.handle.hasRef()).toBe(false);
        expect(referenced?.handle.hasRef()).toBe(true);
        clearTimeout(referenced?.handle);
    });

    test("reports a timer cleared once clearTimeout() is called with its handle, and no other", async () =>
    {
        const recorder = install();
        let clearedTimerFired = false;

        const cleared = setTimeout(() =>
        {
            clearedTimerFired = true;
        }, 5);

        setTimeout(() => undefined, 6);
        clearTimeout(cleared);
        await Bun.sleep(15);

        expect(recorder.timersArmed().map((timer) => timer.isCleared())).toEqual([true, false]);
        expect(clearedTimerFired).toBe(false);
    });

    test("reports a timer fired once its callback has run, and not before or when it was cleared first", async () =>
    {
        const recorder = install();

        setTimeout(() => undefined, 1);

        const cleared = setTimeout(() => undefined, 1);

        setTimeout(() => undefined, 60_000).unref();
        clearTimeout(cleared);

        expect(recorder.timersArmed().map((timer) => timer.hasFired())).toEqual([false, false, false]);

        await Bun.sleep(15);

        expect(recorder.timersArmed().map((timer) => timer.hasFired())).toEqual([true, false, false]);
        clearTimeout(recorder.timersArmed()[2]?.handle);
    });

    test("refuses a second recorder while one is installed, since restoring them out of order would leave a wrapper in place", () =>
    {
        install();

        const refusal = FailureCapture.thrown(() => TimerRecorder.install(), Error);

        expect(refusal.message).toContain("A TimerRecorder is already installed");
    });
});

describe("TimerRecorder.restore()", () =>
{
    test("puts the global setTimeout and clearTimeout back, and records nothing armed after it", () =>
    {
        const originalSetTimeout = globalThis.setTimeout;
        const originalClearTimeout = globalThis.clearTimeout;
        const recorder = install();

        expect(globalThis.setTimeout).not.toBe(originalSetTimeout);

        recorder.restore();
        clearTimeout(setTimeout(() => undefined, 10));

        expect(globalThis.setTimeout).toBe(originalSetTimeout);
        expect(globalThis.clearTimeout).toBe(originalClearTimeout);
        expect(recorder.timersArmed()).toEqual([]);
    });

    test("is idempotent, and lets a new recorder be installed afterwards", () =>
    {
        const originalSetTimeout = globalThis.setTimeout;
        const recorder = install();

        recorder.restore();
        recorder.restore();

        expect(globalThis.setTimeout).toBe(originalSetTimeout);

        const nextRecorder = install();

        expect(globalThis.setTimeout).not.toBe(originalSetTimeout);
        nextRecorder.restore();
        expect(globalThis.setTimeout).toBe(originalSetTimeout);
    });
});
