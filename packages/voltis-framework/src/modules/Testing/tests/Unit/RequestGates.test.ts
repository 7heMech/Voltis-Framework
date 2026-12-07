import { afterEach, describe, expect, test } from "bun:test";

import { RequestGates } from "@voltis/modules/Testing/Internal/Async/RequestGates";
import { FailureCapture } from "@voltis/modules/Testing/Internal/Assertions/FailureCapture";

/**
 * The gates a live fixture's route waits at so a case can run a race in
 * the order it names. A race case is only as good as its gate: a gate
 * that let a request through early, or a wait that resolved before the
 * request was held, would let the case pass on whatever order the
 * runtime chose. This file pins that a request waits until its gate is
 * opened, that `heldAt()` resolves only once as many requests as it
 * named are held and fails loud when they never are, that an opened
 * gate is forgotten, and that `openEvery()` leaves nothing held.
 */

/** Whether `promise` has settled by the time every task already queued has run. */
async function hasSettled(promise: Promise<unknown>): Promise<boolean>
{
    const notYet = Symbol("not settled yet");
    const queuedTasksRan = new Promise<typeof notYet>((resolve) => setImmediate(() => resolve(notYet)));
    const firstToSettle = await Promise.race([promise.then(() => "settled"), queuedTasksRan]);

    return firstToSettle !== notYet;
}

afterEach(() =>
{
    RequestGates.openEvery();
});

describe("RequestGates", () =>
{
    test("a request waits at its gate until the case opens it, and then goes on", async () =>
    {
        const held = RequestGates.waitAt("after-sign-in");

        await RequestGates.heldAt("after-sign-in");

        expect(await hasSettled(held)).toBe(false);

        RequestGates.open("after-sign-in");

        expect(await hasSettled(held)).toBe(true);
    });

    test("heldAt() resolves only once as many requests as it names are waiting, so a race of two starts with both held", async () =>
    {
        const bothHeld = RequestGates.heldAt("racing-request", 2);
        const firstRequest = RequestGates.waitAt("racing-request");

        expect(await hasSettled(bothHeld)).toBe(false);

        const secondRequest = RequestGates.waitAt("racing-request");

        expect(await hasSettled(bothHeld)).toBe(true);
        expect([await hasSettled(firstRequest), await hasSettled(secondRequest)]).toEqual([false, false]);
    });

    test("heldAt() fails after its limit, naming the gate, the count asked for and the count held", async () =>
    {
        const heldRequest = RequestGates.waitAt("after-password-change");
        const failure = await FailureCapture.rejection(async () => await RequestGates.heldAt("after-password-change", 2, 20), Error);

        expect(failure.message).toContain('2 request(s) were not held at the gate "after-password-change" within 20 ms; 1 were.');
        expect(await hasSettled(heldRequest)).toBe(false);
    });

    test("an opened gate is forgotten, so the next request to reach its name waits at a new, closed gate", async () =>
    {
        const first = RequestGates.waitAt("after-email-change");

        await RequestGates.heldAt("after-email-change");
        RequestGates.open("after-email-change");

        const second = RequestGates.waitAt("after-email-change");

        expect(await hasSettled(first)).toBe(true);
        expect(await hasSettled(second)).toBe(false);
    });

    test("opening a gate no request waits at fails loud, so a case cannot open one too early and leave a later request held", () =>
    {
        expect(() => RequestGates.open("never-reached")).toThrow('no request waits at the gate "never-reached"');
    });

    test("openEvery() lets every held request go on and ends every case's wait, so nothing outlives its case", async () =>
    {
        const firstHeld = RequestGates.waitAt("one");
        const secondHeld = RequestGates.waitAt("two");
        const waitForTwo = RequestGates.heldAt("one", 2);

        RequestGates.openEvery();

        expect(await hasSettled(firstHeld)).toBe(true);
        expect(await hasSettled(secondHeld)).toBe(true);
        expect(await hasSettled(waitForTwo)).toBe(true);
    });
});
