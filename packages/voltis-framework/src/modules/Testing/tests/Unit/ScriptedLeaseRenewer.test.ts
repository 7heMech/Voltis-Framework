import { describe, expect, test } from "bun:test";

import { FailureCapture } from "#voltis/modules/Testing/Internal/Assertions/FailureCapture";
import { ScriptedLeaseRenewer } from "#voltis/modules/Testing/Internal/Queue/ScriptedLeaseRenewer";

/**
 * The renewer an in-process lease thread renews through. The worker suites
 * script it to lose a lease, fail a renewal or hang one, and read back
 * every renewal it was asked for, so a renewer that answered out of order
 * or forgot a renewal would hide exactly what those suites look for.
 */

const LEASE = { jobId: "0197c0de-0000-7000-8000-000000000001", workerId: "worker-a" };

describe("ScriptedLeaseRenewer", () =>
{
    test("answers its script in order, then settled, recording each lease it renewed", async () =>
    {
        const renewer = new ScriptedLeaseRenewer().answerNext("settled", "lease-lost");

        expect(await renewer.renew(LEASE)).toBe("settled");
        expect(await renewer.renew(LEASE)).toBe("lease-lost");
        expect(await renewer.renew(LEASE)).toBe("settled");
        expect(renewer.renewals).toEqual([LEASE, LEASE, LEASE]);
    });

    test("a scripted error is thrown by that renewal alone", async () =>
    {
        const renewer = new ScriptedLeaseRenewer().answerNext(new Error("the database is unreachable"));

        const failure = await FailureCapture.rejection(async () => await renewer.renew(LEASE), Error);

        expect(failure.message).toBe("the database is unreachable");
        expect(await renewer.renew(LEASE)).toBe("settled");
    });

    test("a hung renewal waits until released, with the settlement the test gives it", async () =>
    {
        const renewer = new ScriptedLeaseRenewer().answerNext("hang");
        const heard: { answer: string | null } = { answer: null };
        const renewal = renewer.renew(LEASE).then((settlement) =>
        {
            heard.answer = settlement;
        });

        await Bun.sleep(5);

        expect(heard.answer).toBe(null);
        expect(renewer.hungCount).toBe(1);

        renewer.releaseHung("lease-lost");
        await renewal;

        expect(heard.answer).toBe("lease-lost");
        expect(renewer.hungCount).toBe(0);
    });

    test("releasing with nothing hung fails, naming that nothing is waiting", () =>
    {
        const failure = FailureCapture.thrown(() => new ScriptedLeaseRenewer().releaseHung("settled"), Error);

        expect(failure.message).toBe("No renewal is hung, so there is nothing to release.");
    });

    test("open() and close() are counted, and reject with the failures they were given", async () =>
    {
        const working = new ScriptedLeaseRenewer();

        await working.open();
        await working.close();
        await working.close();

        expect({ opens: working.opens, closes: working.closes }).toEqual({ opens: 1, closes: 2 });

        const failing = new ScriptedLeaseRenewer({ openFailure: new Error("refused"), closeFailure: new Error("already gone") });

        expect((await FailureCapture.rejection(async () => await failing.open(), Error)).message).toBe("refused");
        expect((await FailureCapture.rejection(async () => await failing.close(), Error)).message).toBe("already gone");
    });

    test("failHung() makes the oldest hung renewal reject with the failure given, and fails when none is waiting", async () =>
    {
        const renewer = new ScriptedLeaseRenewer().answerNext("hang");
        const renewal = FailureCapture.rejection(async () => await renewer.renew(LEASE), Error);

        await Bun.sleep(1);
        renewer.failHung(new Error("the store gave out"));

        expect((await renewal).message).toBe("the store gave out");
        expect(renewer.hungCount).toBe(0);
        expect(FailureCapture.thrown(() => renewer.failHung(new Error("again")), Error).message)
            .toBe("No renewal is hung, so there is nothing to release.");
    });

    test("under opensWhenReleased, open() is counted at once and finishes only once releaseOpen() is called", async () =>
    {
        const slow = new ScriptedLeaseRenewer({ opensWhenReleased: true });
        let hasOpened = false;
        const opening = slow.open().then(() =>
        {
            hasOpened = true;
        });

        await Bun.sleep(5);

        expect([slow.opens, hasOpened]).toEqual([1, false]);

        slow.releaseOpen();
        await opening;

        expect(hasOpened).toBe(true);
    });

    test("releaseOpen() before open() lets the open finish at once, and a gated open still rejects with its failure", async () =>
    {
        const released = new ScriptedLeaseRenewer({ opensWhenReleased: true });

        released.releaseOpen();
        await released.open();

        const failing = new ScriptedLeaseRenewer({ opensWhenReleased: true, openFailure: new Error("refused") });
        const rejection = FailureCapture.rejection(async () => await failing.open(), Error);

        failing.releaseOpen();

        expect((await rejection).message).toBe("refused");
    });
});
