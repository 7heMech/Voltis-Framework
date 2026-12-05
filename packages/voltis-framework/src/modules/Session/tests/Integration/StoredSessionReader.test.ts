import { describe, expect, test } from "bun:test";

import { Clock } from "@voltis/modules/DateTime/Clock";
import { SessionUserIdType } from "@voltis/modules/Session/Enums/SessionUserIdType";
import { SessionFrameworkKeys } from "@voltis/modules/Session/Internal/SessionFrameworkKeys";
import { FailureCapture } from "@voltis/modules/Testing/Internal/Assertions/FailureCapture";
import { SessionTestWiring } from "@voltis/modules/Testing/Internal/Session/SessionTestWiring";

/**
 * `StoredSessionReader` reads stored sessions for another framework
 * module outside any request: the Auth module asks it, for each open
 * stream, whether the stream's session is still live, whose it is, and
 * what the session holds under one of the Auth module's own keys. A
 * session it calls live when a request would find it gone would keep a
 * signed-out user's stream open, and a key it read for any module would
 * hand out the CSRF token or an application's values. So this file pins
 * that live is judged as a request's load judges it, that only a key
 * kept for another module is read, that an id that is no session id
 * reaches no store, that an id in capitals is the same session, and
 * each outcome of a read.
 */

/** The stamp the Auth module keeps under its key, a UUID's text. */
const STORED_STAMP = "0190c3f4-8a51-7c2e-9b3d-5e6f7a8b9c0d";

const STAMP_KEY = SessionFrameworkKeys.AUTH_SESSIONS_INVALIDATED_STAMP;

/** Text that is no session id: a session id is a UUID's text. */
const IDS_THAT_NAME_NO_SESSION: readonly (readonly [string, string])[] = [
    ["an empty string", ""],
    ["a UUID one character short", "0190c3f4-8a51-7c2e-9b3d-5e6f7a8b9c0"],
    ["a UUID with a character outside hex", "0190c3f4-8a51-7c2e-9b3d-5e6f7a8b9c0z"],
    ["a UUID with its hyphens taken out", "0190c3f48a517c2e9b3d5e6f7a8b9c0d"],
    ["SQL", "' or 1=1 --"],
    ["a UUID with a NUL after it", "0190c3f4-8a51-7c2e-9b3d-5e6f7a8b9c0d\x00"],
];

describe("StoredSessionReader — liveOwnersOf()", () =>
{
    SessionTestWiring.installIsolation();

    test("answers each live session with its user, and a guest's with null", async () =>
    {
        const wiring = SessionTestWiring.create();
        const signedIn = await wiring.withSession({ userId: 42 });
        const guest = await wiring.withSession();

        const owners = await wiring.storedSessionReader.liveOwnersOf([signedIn.record.id, guest.record.id]);

        expect(Object.fromEntries(owners)).toEqual({ [signedIn.record.id]: 42, [guest.record.id]: null });
    });

    test("leaves out a session past its absolute deadline, one idle for the idle timeout, one deleted and one never stored, as a request's load would find none of them", async () =>
    {
        const wiring = SessionTestWiring.create();
        const now = Clock.now();
        const live = await wiring.withSession({ userId: 1 });
        const pastItsDeadline = await wiring.withSession({ userId: 2, expiresAt: now });
        const idle = await wiring.withSession({ userId: 3, lastActivityAt: now.minus({ milliseconds: wiring.settings.idleTimeoutMs }) });
        const deleted = await wiring.withSession({ userId: 4 });

        await wiring.driver.deleteById(deleted.record.id);

        const owners = await wiring.storedSessionReader.liveOwnersOf([
            live.record.id,
            pastItsDeadline.record.id,
            idle.record.id,
            deleted.record.id,
            Bun.randomUUIDv7(),
        ]);

        expect([...owners.keys()]).toEqual([live.record.id]);
    });

    test("a session one millisecond inside each limit is live", async () =>
    {
        const wiring = SessionTestWiring.create();
        const now = Clock.now();
        const nearlyIdle = await wiring.withSession({ userId: 5, lastActivityAt: now.minus({ milliseconds: wiring.settings.idleTimeoutMs - 1 }) });
        const nearlyPastItsDeadline = await wiring.withSession({ userId: 6, expiresAt: now.plus({ milliseconds: 1 }) });

        const owners = await wiring.storedSessionReader.liveOwnersOf([nearlyIdle.record.id, nearlyPastItsDeadline.record.id]);

        expect(Object.fromEntries(owners)).toEqual({ [nearlyIdle.record.id]: 5, [nearlyPastItsDeadline.record.id]: 6 });
    });

    test("a user id of the uuid kind is answered as the session holds it", async () =>
    {
        const wiring = SessionTestWiring.create({ session: { userIdType: SessionUserIdType.Uuid } });
        const userId = "6f1c2d3e-4b5a-4c6d-8e7f-901a2b3c4d5e";
        const signedIn = await wiring.withSession({ userId: userId });

        expect(Object.fromEntries(await wiring.storedSessionReader.liveOwnersOf([signedIn.record.id]))).toEqual({ [signedIn.record.id]: userId });
    });

    test.each(IDS_THAT_NAME_NO_SESSION)("%s names no session: it reaches no store and is left out of the answer", async (_label, candidate) =>
    {
        const wiring = SessionTestWiring.create();

        await wiring.withSession({ userId: 42 });
        wiring.driver.clearCalls();

        const owners = await wiring.storedSessionReader.liveOwnersOf([candidate]);

        expect(owners.size).toBe(0);
        expect(wiring.driver.calls).toEqual([]);
    });

    test("an empty list of ids reaches no store", async () =>
    {
        const wiring = SessionTestWiring.create();

        expect((await wiring.storedSessionReader.liveOwnersOf([])).size).toBe(0);
        expect(wiring.driver.calls).toEqual([]);
    });

    test("an id that names no session among real ones is left out, and the real ones are still read", async () =>
    {
        const wiring = SessionTestWiring.create();
        const signedIn = await wiring.withSession({ userId: 42 });

        const owners = await wiring.storedSessionReader.liveOwnersOf(["not-a-session-id", signedIn.record.id]);

        expect(Object.fromEntries(owners)).toEqual({ [signedIn.record.id]: 42 });
        expect(wiring.driver.callsOf("findLiveOwnersByIds")).toBe(1);
    });

    test("an id given in capitals is the same session, answered under the spelling it was given in, beside the same id in lower case", async () =>
    {
        const wiring = SessionTestWiring.create();
        const signedIn = await wiring.withSession({ userId: 42 });
        const inCapitals = signedIn.record.id.toUpperCase();

        const owners = await wiring.storedSessionReader.liveOwnersOf([inCapitals, signedIn.record.id]);

        expect(Object.fromEntries(owners)).toEqual({ [inCapitals]: 42, [signedIn.record.id]: 42 });
    });
});

describe("StoredSessionReader — frameworkValueOf()", () =>
{
    SessionTestWiring.installIsolation();

    test("answers every id given with a named outcome: held with the value, none, unreadable, and not live", async () =>
    {
        const wiring = SessionTestWiring.create();
        const holdingTheStamp = await wiring.withSession({ userId: 1, values: { [STAMP_KEY]: STORED_STAMP } });
        const holdingNone = await wiring.withSession({ userId: 2, values: { "cart.coupon": "SPRING" } });
        const holdingWhatCannotBeRead = await wiring.withSession({ userId: 3, values: { [STAMP_KEY]: { $voltis: "money", value: "5" } } });
        const pastItsDeadline = await wiring.withSession({ userId: 4, values: { [STAMP_KEY]: STORED_STAMP }, expiresAt: Clock.now() });
        const neverStored = Bun.randomUUIDv7();

        const values = await wiring.storedSessionReader.frameworkValueOf([
            holdingTheStamp.record.id,
            holdingNone.record.id,
            holdingWhatCannotBeRead.record.id,
            pastItsDeadline.record.id,
            neverStored,
        ], STAMP_KEY);

        expect(Object.fromEntries(values)).toEqual({
            [holdingTheStamp.record.id]: { state: "held", value: STORED_STAMP },
            [holdingNone.record.id]: { state: "none" },
            [holdingWhatCannotBeRead.record.id]: { state: "unreadable" },
            [pastItsDeadline.record.id]: { state: "not-live" },
            [neverStored]: { state: "not-live" },
        });
    });

    test("an id given in capitals is read as the same session, and its value answered under the spelling it was given in", async () =>
    {
        const wiring = SessionTestWiring.create();
        const holdingTheStamp = await wiring.withSession({ userId: 1, values: { [STAMP_KEY]: STORED_STAMP } });
        const inCapitals = holdingTheStamp.record.id.toUpperCase();

        const values = await wiring.storedSessionReader.frameworkValueOf([inCapitals], STAMP_KEY);

        expect(Object.fromEntries(values)).toEqual({ [inCapitals]: { state: "held", value: STORED_STAMP } });
    });

    test("a held value is decoded and frozen, as a request reads it", async () =>
    {
        const wiring = SessionTestWiring.create();
        const record = { impersonatedUserId: 7, readOnly: true };
        const impersonating = await wiring.withSession({ userId: 1, values: { [SessionFrameworkKeys.AUTH_IMPERSONATION]: record } });

        const outcome = (await wiring.storedSessionReader.frameworkValueOf([impersonating.record.id], SessionFrameworkKeys.AUTH_IMPERSONATION))
            .get(impersonating.record.id);

        expect(outcome).toEqual({ state: "held", value: record });
        expect(outcome?.state === "held" && Object.isFrozen(outcome.value)).toBe(true);
    });

    test.each(IDS_THAT_NAME_NO_SESSION)("%s is answered as not live, and reaches no store", async (_label, candidate) =>
    {
        const wiring = SessionTestWiring.create();
        const values = await wiring.storedSessionReader.frameworkValueOf([candidate], STAMP_KEY);

        expect(Object.fromEntries(values)).toEqual({ [candidate]: { state: "not-live" } });
        expect(wiring.driver.calls).toEqual([]);
    });

    test.each([
        ["the session's own CSRF token", SessionFrameworkKeys.CSRF_TOKEN],
        ["the flashed input", SessionFrameworkKeys.OLD_INPUT],
        ["an application's key", "cart.coupon"],
        ["a framework-looking key no module was given", "$auth_unregistered"],
        ["a kept key in capitals", STAMP_KEY.toUpperCase()],
    ])("refuses %s before any store is read, naming the key", async (_label, frameworkKey) =>
    {
        const wiring = SessionTestWiring.create();
        const signedIn = await wiring.withSession({ userId: 42, values: { [SessionFrameworkKeys.CSRF_TOKEN]: "C".repeat(43), "cart.coupon": "SPRING" } });

        wiring.driver.clearCalls();

        const refusal = await FailureCapture.rejection(async () => await wiring.storedSessionReader.frameworkValueOf([signedIn.record.id], frameworkKey), Error);

        expect(refusal.message).toBe(
            `StoredSessionReader reads only a key SessionFrameworkKeys keeps for another framework module, and '${frameworkKey}' is not one.`
        );
        expect(wiring.driver.calls).toEqual([]);
    });
});
