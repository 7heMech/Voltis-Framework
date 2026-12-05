import { afterEach, describe, expect, spyOn, test } from "bun:test";

import { CallAbortSignal } from "@voltis/modules/Client/Internal/CallAbortSignal";
import { TimerRecorder } from "@voltis/modules/Testing/Internal/Timers/TimerRecorder";

/**
 * The signal one call of the browser client sends its requests with.
 * It is what turns the client's time limit and the caller's own signal
 * into one abort, so it has to end the call for whichever comes first,
 * with that one's reason, and leave nothing behind once the call is
 * over: a timer left armed keeps a page's work alive, and a listener
 * left on the caller's signal keeps the call reachable for as long as
 * the page keeps that signal.
 */

/** A timeout error a case can recognise by identity, naming the limit it was made for. */
class LimitPassedError extends Error
{
    public static readonly displayName: string = "LimitPassedError";

    public constructor(public readonly timeoutMs: number)
    {
        super(`The limit of ${timeoutMs} ms passed.`);
        this.name = "LimitPassedError";
    }
}

function makeLimitPassedError(timeoutMs: number): Error
{
    return new LimitPassedError(timeoutMs);
}

let recorder: TimerRecorder | null = null;

/** Records every timer armed from here on, arming those asked for with a delay in `shortened` for a millisecond. */
function recordTimers(...shortened: readonly number[]): TimerRecorder
{
    recorder = TimerRecorder.install({ shortenedDelays: new Map(shortened.map((delayMs) => [delayMs, 1])) });

    return recorder;
}

/** Resolves with the reason `signal` aborts with. */
function abortReasonOf(signal: AbortSignal): Promise<unknown>
{
    return new Promise<unknown>((resolveReason) =>
    {
        signal.addEventListener("abort", () => resolveReason(signal.reason), { once: true });
    });
}

/** The signal a call was given; fails when it was given none. */
function requireSignal(callSignal: CallAbortSignal): AbortSignal
{
    const signal = callSignal.signal;

    if (signal === undefined)
    {
        throw new Error("The call was given no signal.");
    }

    return signal;
}

afterEach(() =>
{
    recorder?.restore();
    recorder = null;
});

describe("CallAbortSignal — a call with a time limit", () =>
{
    test("is sent with a signal of its own, not the caller's, and starts one timer for the limit", () =>
    {
        const timers = recordTimers();
        const callerSignal = new AbortController().signal;
        const callSignal = CallAbortSignal.start(callerSignal, 4_321, makeLimitPassedError);

        expect(callSignal.signal).not.toBe(callerSignal);
        expect(requireSignal(callSignal).aborted).toBe(false);
        expect(timers.timersArmed().map((timer) => timer.requestedDelayMs)).toEqual([4_321]);

        callSignal.release();
    });

    test("when the limit passes it aborts with the error made from the limit, which timeoutError then holds", async () =>
    {
        recordTimers(60);

        const callSignal = CallAbortSignal.start(undefined, 60, makeLimitPassedError);
        const abortReason = await abortReasonOf(requireSignal(callSignal));

        expect(abortReason).toBeInstanceOf(LimitPassedError);
        expect((abortReason as LimitPassedError).timeoutMs).toBe(60);
        expect(callSignal.timeoutError).toBe(abortReason as Error);
    });

    test("timeoutError is null while the limit has not passed, and the error is made only when it does", () =>
    {
        recordTimers();

        const madeFor: number[] = [];
        const callSignal = CallAbortSignal.start(undefined, 4_321, (timeoutMs) =>
        {
            madeFor.push(timeoutMs);

            return new LimitPassedError(timeoutMs);
        });

        expect(callSignal.timeoutError).toBeNull();
        expect(madeFor).toEqual([]);

        callSignal.release();
    });

    test("release() clears the limit's timer once the call has its answer, so nothing of the call is left armed", () =>
    {
        const timers = recordTimers();
        const callSignal = CallAbortSignal.start(undefined, 4_321, makeLimitPassedError);

        callSignal.release();

        expect(timers.timersArmedFor(4_321).map((timer) => [timer.isCleared(), timer.hasFired()])).toEqual([[true, false]]);
        expect(requireSignal(callSignal).aborted).toBe(false);
        expect(callSignal.timeoutError).toBeNull();
    });

    test("release() stops listening to the caller's signal: an abort after it leaves the call's signal as it was", () =>
    {
        recordTimers();

        const caller = new AbortController();
        const callSignal = CallAbortSignal.start(caller.signal, 4_321, makeLimitPassedError);

        callSignal.release();
        caller.abort(new Error("the page moved on after the answer"));

        expect(requireSignal(callSignal).aborted).toBe(false);
    });

    test("the caller's abort ends the call with the caller's own reason, not a timeout, and clears the limit's timer", () =>
    {
        const timers = recordTimers();
        const caller = new AbortController();
        const callerReason = new Error("cancelled by the page");
        const callSignal = CallAbortSignal.start(caller.signal, 4_321, makeLimitPassedError);

        caller.abort(callerReason);

        expect(requireSignal(callSignal).reason).toBe(callerReason);
        expect(callSignal.timeoutError).toBeNull();
        expect(timers.timersArmedFor(4_321).map((timer) => [timer.isCleared(), timer.hasFired()])).toEqual([[true, false]]);
    });

    test("a caller's signal that had already aborted aborts the call at once with its reason, arms no timer and adds no listener", () =>
    {
        const timers = recordTimers();
        const callerReason = new Error("already gone");
        const callerSignal = AbortSignal.abort(callerReason);
        const addListener = spyOn(callerSignal, "addEventListener");
        const callSignal = CallAbortSignal.start(callerSignal, 4_321, makeLimitPassedError);

        expect(requireSignal(callSignal).aborted).toBe(true);
        expect(requireSignal(callSignal).reason).toBe(callerReason);
        expect(timers.timersArmed()).toEqual([]);
        expect(addListener.mock.calls).toEqual([]);
    });

    test.each([
        ["the call released after its answer", (_caller: AbortController, callSignal: CallAbortSignal) => callSignal.release()],
        ["the caller's abort", (caller: AbortController) => caller.abort(new Error("cancelled"))],
    ])("every listener added to the caller's signal is removed again, after %s", (_label, endTheCall) =>
    {
        recordTimers();

        const caller = new AbortController();
        const addListener = spyOn(caller.signal, "addEventListener");
        const removeListener = spyOn(caller.signal, "removeEventListener");
        const callSignal = CallAbortSignal.start(caller.signal, 4_321, makeLimitPassedError);

        endTheCall(caller, callSignal);

        expect(addListener.mock.calls.map((call) => call[0])).toEqual(["abort"]);
        expect(removeListener.mock.calls.map((call) => call[1])).toContain(addListener.mock.calls[0]?.[1]);
    });

    test("every listener added to the caller's signal is removed again once the limit has passed", async () =>
    {
        recordTimers(60);

        const caller = new AbortController();
        const addListener = spyOn(caller.signal, "addEventListener");
        const removeListener = spyOn(caller.signal, "removeEventListener");
        const callSignal = CallAbortSignal.start(caller.signal, 60, makeLimitPassedError);

        await abortReasonOf(requireSignal(callSignal));

        expect(removeListener.mock.calls.map((call) => call[1])).toContain(addListener.mock.calls[0]?.[1]);
    });
});

describe("CallAbortSignal — a call with no time limit", () =>
{
    test("is sent with the caller's own signal, and arms no timer", () =>
    {
        const timers = recordTimers();
        const callerSignal = new AbortController().signal;
        const callSignal = CallAbortSignal.start(callerSignal, null, makeLimitPassedError);

        expect(callSignal.signal).toBe(callerSignal);
        expect(timers.timersArmed()).toEqual([]);
    });

    test("is sent with no signal at all when its caller gave none, and release() is harmless", () =>
    {
        const callSignal = CallAbortSignal.start(undefined, null, makeLimitPassedError);

        callSignal.release();

        expect(callSignal.signal).toBeUndefined();
        expect(callSignal.timeoutError).toBeNull();
    });
});

test("carries the minification-safe displayName", () =>
{
    expect(CallAbortSignal.displayName).toBe("CallAbortSignal");
});
