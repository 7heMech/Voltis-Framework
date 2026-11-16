import { afterEach, describe, expect, test } from "bun:test";

import { Clock } from "@voltis/modules/DateTime/Clock";
import { SessionUserIdType } from "@voltis/modules/Session/Enums/SessionUserIdType";
import { SessionInTransactionError } from "@voltis/modules/Session/Errors/SessionInTransactionError";
import { SessionUserIdError } from "@voltis/modules/Session/Errors/SessionUserIdError";
import { SessionsRevokedEvent } from "@voltis/modules/Session/Events/SessionsRevokedEvent";
import type { SessionManager } from "@voltis/modules/Session/SessionManager";
import { FailureCapture } from "@voltis/modules/Testing/Internal/Assertions/FailureCapture";
import { FakeDatabase } from "@voltis/modules/Testing/Internal/Database/FakeDatabase";
import { ensureTestLoggerBootstrapped } from "@voltis/modules/Testing/Internal/Logging/LoggingTestHelpers";
import { SessionEventRecording } from "@voltis/modules/Testing/Internal/Session/SessionEventRecording";
import type { SessionTestWiringOptions } from "@voltis/modules/Testing/Internal/Session/SessionTestWiring";
import { SessionTestWiring } from "@voltis/modules/Testing/Internal/Session/SessionTestWiring";

/**
 * `SessionManager`, the session store as code outside a request reaches
 * it: a user's device list, the revocations a "sign out" button or an
 * administrator makes, and the prune. A revocation must never reach a
 * session that is not the caller's to revoke, every id is checked before
 * any statement runs, and no write runs inside a database transaction,
 * where it would roll back after its event had gone out, or wait for ever
 * on a row the transaction holds.
 */

const CHROME_ON_MAC = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36";

const SAFARI_ON_IPHONE = "Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1";

const ADA = "0197a77e-1000-7000-8000-00000000ada1";

const BOB = "0197a77e-1000-7000-8000-00000000b0b1";

/** A wiring whose session events are recorded. */
function recordedWiring(options: SessionTestWiringOptions = {}): { readonly wiring: SessionTestWiring; readonly recording: SessionEventRecording }
{
    const recording = SessionEventRecording.create();

    return { wiring: SessionTestWiring.create({ ...options, frameworkEvents: recording.frameworkEvents }), recording: recording };
}

/** The revocation events the recording heard, as their scope and count. */
function revocationsHeard(recording: SessionEventRecording): readonly (readonly unknown[])[]
{
    return recording.recorder.events()
        .filter((event): event is SessionsRevokedEvent => event instanceof SessionsRevokedEvent)
        .map((event) => [event.scope, event.revokedCount]);
}

/** The driver's verbs called so far, leaving out readiness checks. */
function driverCalls(wiring: SessionTestWiring): readonly string[]
{
    return wiring.driver.calls.map((call) => call.verb).filter((verb) => verb !== "requireReady");
}

const fakeDatabases: FakeDatabase[] = [];

/** A fake database with a second connection, whose manager the wiring registers as the Database module does. */
function fakeDatabaseWithTwoConnections(): FakeDatabase
{
    ensureTestLoggerBootstrapped();

    const fakeDatabase = FakeDatabase.create({
        extraConnections: { archive: { driver: "postgres", host: "archive.internal", database: "archive_db", username: "app_user" } },
    });

    fakeDatabases.push(fakeDatabase);

    return fakeDatabase;
}

afterEach(async () =>
{
    for (const fakeDatabase of fakeDatabases.splice(0))
    {
        await fakeDatabase.release();
    }
});

describe("SessionManager — listForUser()", () =>
{
    SessionTestWiring.installIsolation();

    test("lists the user's live sessions, the most recently used first, and none of another user's or a guest's", async () =>
    {
        const { wiring } = recordedWiring();
        const older = await wiring.withSession({ userId: 42, lastActivityAt: Clock.now().minus({ hours: 2 }) });
        const newer = await wiring.withSession({ userId: 42, lastActivityAt: Clock.now().minus({ minutes: 5 }) });

        await wiring.withSession({ userId: 7 });
        await wiring.withSession({ userId: null });

        const listed = await wiring.manager.listForUser(42);

        expect(listed.map((summary) => summary.id)).toEqual([newer.record.id, older.record.id]);
    });

    test("leaves out a session at its absolute deadline or unused for the whole idle timeout, and keeps one a millisecond short of either", async () =>
    {
        const { wiring } = recordedWiring();
        const idleTimeoutMs = wiring.settings.idleTimeoutMs;
        const atDeadline = await wiring.withSession({ userId: 42, expiresAt: Clock.now() });
        const beforeDeadline = await wiring.withSession({ userId: 42, expiresAt: Clock.now().plus({ milliseconds: 1 }) });
        const idle = await wiring.withSession({ userId: 42, lastActivityAt: Clock.now().minus({ milliseconds: idleTimeoutMs }) });
        const almostIdle = await wiring.withSession({ userId: 42, lastActivityAt: Clock.now().minus({ milliseconds: idleTimeoutMs - 1 }) });
        const listedIds = (await wiring.manager.listForUser(42)).map((summary) => summary.id);

        expect(listedIds.toSorted()).toEqual([beforeDeadline.record.id, almostIdle.record.id].toSorted());
        expect(listedIds).not.toContain(atDeadline.record.id);
        expect(listedIds).not.toContain(idle.record.id);
    });

    test("each summary carries its declared fields and nothing else: no token hash, no values and no user id", async () =>
    {
        const { wiring } = recordedWiring();
        const seeded = await wiring.withSession({ userId: 42, values: { "cart.coupon": "SPRING" }, ipAddress: "203.0.113.7", userAgent: CHROME_ON_MAC });
        const [summary] = await wiring.manager.listForUser(42);

        expect(Object.keys(summary ?? {}).toSorted()).toEqual(["createdAt", "device", "expiresAt", "id", "ipAddress", "lastActivityAt", "userAgent"]);
        expect([summary?.id, summary?.ipAddress, summary?.userAgent]).toEqual([seeded.record.id, "203.0.113.7", CHROME_ON_MAC]);
        expect(JSON.stringify(Object.values(summary ?? {}).filter((value) => typeof value === "string"))).not.toContain(seeded.record.tokenHash);
    });

    test("each summary's device is read from its stored user agent, and is null for a session that stored none", async () =>
    {
        const { wiring } = recordedWiring();

        await wiring.withSession({ userId: 42, userAgent: CHROME_ON_MAC, lastActivityAt: Clock.now().minus({ minutes: 1 }) });
        await wiring.withSession({ userId: 42, userAgent: SAFARI_ON_IPHONE, lastActivityAt: Clock.now().minus({ minutes: 2 }) });
        await wiring.withSession({ userId: 42, userAgent: null, lastActivityAt: Clock.now().minus({ minutes: 3 }) });

        const devices = (await wiring.manager.listForUser(42)).map((summary) => summary.device);

        expect(devices.map((device) => [device?.browserName ?? null, device?.operatingSystemName ?? null, device?.type ?? null])).toEqual([
            ["Chrome", "macOS", "desktop"],
            ["Safari", "iOS", "mobile"],
            [null, null, null],
        ]);
        expect(devices[2]).toBeNull();
    });

    test("a user id that does not fit session.userIdType is refused before any statement runs", async () =>
    {
        const { wiring } = recordedWiring();

        for (const userId of ["42", 2 ** 53, 1.5, Number.NaN, null] as const)
        {
            const refusal = await FailureCapture.rejection(async () => await wiring.manager.listForUser(userId as never), SessionUserIdError);

            expect(refusal.expectedType).toBe("bigint");
        }

        expect(driverCalls(wiring)).toEqual([]);
    });

    test("with uuid user ids, a user's sessions are found by the uuid in either case", async () =>
    {
        const { wiring } = recordedWiring({ session: { userIdType: SessionUserIdType.Uuid } });
        const seeded = await wiring.withSession({ userId: ADA });

        expect((await wiring.manager.listForUser(ADA.toUpperCase())).map((summary) => summary.id)).toEqual([seeded.record.id]);
        expect(await FailureCapture.rejection(async () => await wiring.manager.listForUser(42), SessionUserIdError)).toBeInstanceOf(SessionUserIdError);
    });

    test("reading inside a database transaction is allowed: only writes are refused there", async () =>
    {
        const fakeDatabase = fakeDatabaseWithTwoConnections();
        const { wiring } = recordedWiring({ databaseManager: fakeDatabase.manager });
        const seeded = await wiring.withSession({ userId: 42 });
        const listed = await fakeDatabase.manager.connection().transaction(async () => await wiring.manager.listForUser(42));

        expect(listed.map((summary) => summary.id)).toEqual([seeded.record.id]);
    });
});

describe("SessionManager — revokeForUser()", () =>
{
    SessionTestWiring.installIsolation();

    test("revokes the user's own session and reports it, so that session stops working", async () =>
    {
        const { wiring, recording } = recordedWiring();
        const own = await wiring.withSession({ userId: 42 });

        expect(await wiring.manager.revokeForUser(42, own.record.id)).toEqual({ outcome: "revoked" });
        expect(wiring.driver.storedRecord(own.record.id)).toBeNull();
        expect(revocationsHeard(recording)).toEqual([[{ kind: "one-session", sessionId: own.record.id }, 1]]);
    });

    test("given another user's session id, or a guest's, it revokes nothing, whatever id the request carried, and dispatches nothing", async () =>
    {
        const { wiring, recording } = recordedWiring();
        const someoneElses = await wiring.withSession({ userId: 7 });
        const guests = await wiring.withSession({ userId: null });

        expect(await wiring.manager.revokeForUser(42, someoneElses.record.id)).toEqual({ outcome: "not-found" });
        expect(await wiring.manager.revokeForUser(42, guests.record.id)).toEqual({ outcome: "not-found" });
        expect(wiring.driver.storedRecord(someoneElses.record.id)).toEqual(someoneElses.record);
        expect(wiring.driver.storedRecord(guests.record.id)).toEqual(guests.record);
        expect(recording.namesHeard()).toEqual([]);
    });

    test("a session id that is not a uuid names no session: not-found, with no statement and no event", async () =>
    {
        const { wiring, recording } = recordedWiring();

        for (const sessionId of ["", "not-a-uuid", "{0197a77e-1000-7000-8000-00000000ada1}", "' OR 1=1 --", `${ADA} `])
        {
            expect([sessionId, await wiring.manager.revokeForUser(42, sessionId)]).toEqual([sessionId, { outcome: "not-found" }]);
        }

        expect(driverCalls(wiring)).toEqual([]);
        expect(recording.namesHeard()).toEqual([]);
    });

    test("a user id that does not fit session.userIdType is refused before the session id is even looked at", async () =>
    {
        const { wiring } = recordedWiring();
        const own = await wiring.withSession({ userId: 42 });

        await FailureCapture.rejection(async () => await wiring.manager.revokeForUser("42" as never, own.record.id), SessionUserIdError);

        expect(driverCalls(wiring)).toEqual([]);
        expect(wiring.driver.storedRecord(own.record.id)).toEqual(own.record);
    });

    test("an id in upper case names the same session, as the uuid column reads it", async () =>
    {
        const { wiring } = recordedWiring();
        const own = await wiring.withSession({ userId: 42 });

        expect(await wiring.manager.revokeForUser(42, own.record.id.toUpperCase())).toEqual({ outcome: "revoked" });
        expect(wiring.driver.storedRecord(own.record.id)).toBeNull();
    });
});

describe("SessionManager — revoke(), revokeAllForUser() and revokeEverySession()", () =>
{
    SessionTestWiring.installIsolation();

    test("revoke() revokes any session by its id, whoever it belongs to, and answers not-found, dispatching nothing, for an id no session has", async () =>
    {
        const { wiring, recording } = recordedWiring();
        const someones = await wiring.withSession({ userId: 7 });
        const unknownId = "0197a77e-1000-7000-8000-000000000000";

        expect(await wiring.manager.revoke(someones.record.id)).toEqual({ outcome: "revoked" });
        expect(await wiring.manager.revoke(unknownId)).toEqual({ outcome: "not-found" });
        expect(await wiring.manager.revoke("not-a-uuid")).toEqual({ outcome: "not-found" });
        expect(revocationsHeard(recording)).toEqual([[{ kind: "one-session", sessionId: someones.record.id }, 1]]);
    });

    test("revokeAllForUser() revokes every session of the user, sparing the one named, and never another user's or a guest's", async () =>
    {
        const { wiring, recording } = recordedWiring();
        const spared = await wiring.withSession({ userId: 42 });
        const elsewhere = [await wiring.withSession({ userId: 42 }), await wiring.withSession({ userId: 42 })];
        const someoneElses = await wiring.withSession({ userId: 7 });
        const guests = await wiring.withSession({ userId: null });

        expect(await wiring.manager.revokeAllForUser(42, { except: spared.record.id })).toBe(2);
        expect(wiring.driver.storedRecords().map((record) => record.id).toSorted()).toEqual([spared.record.id, someoneElses.record.id, guests.record.id].toSorted());
        expect(elsewhere.map((seeded) => wiring.driver.storedRecord(seeded.record.id))).toEqual([null, null]);
        expect(revocationsHeard(recording)).toEqual([[{ kind: "user", userId: 42, sparedSessionId: spared.record.id }, 2]]);
    });

    test("an except that is not a uuid spares nothing, and the event says none was spared", async () =>
    {
        const { wiring, recording } = recordedWiring();

        await wiring.withSession({ userId: 42 });
        await wiring.withSession({ userId: 42 });

        expect(await wiring.manager.revokeAllForUser(42, { except: "not-a-uuid" })).toBe(2);
        expect(revocationsHeard(recording)).toEqual([[{ kind: "user", userId: 42, sparedSessionId: null }, 2]]);
    });

    test("an except naming another user's session spares none of this user's, and leaves the other user's alone", async () =>
    {
        const { wiring } = recordedWiring();
        const someoneElses = await wiring.withSession({ userId: 7 });

        await wiring.withSession({ userId: 42 });

        expect(await wiring.manager.revokeAllForUser(42, { except: someoneElses.record.id })).toBe(1);
        expect(wiring.driver.storedRecord(someoneElses.record.id)).toEqual(someoneElses.record);
    });

    test("revokeEverySession() revokes every user's and every guest's session and reports the count", async () =>
    {
        const { wiring, recording } = recordedWiring();

        await wiring.withSession({ userId: 42 });
        await wiring.withSession({ userId: 7 });
        await wiring.withSession({ userId: null });

        expect(await wiring.manager.revokeEverySession()).toBe(3);
        expect(wiring.driver.storedRecords()).toEqual([]);
        expect(revocationsHeard(recording)).toEqual([[{ kind: "everyone" }, 3]]);
    });

    test("a revocation that finds no session to delete dispatches nothing: a user with none, and an empty store", async () =>
    {
        const { wiring, recording } = recordedWiring();

        expect(await wiring.manager.revokeAllForUser(42)).toBe(0);
        expect(await wiring.manager.revokeEverySession()).toBe(0);
        expect(recording.namesHeard()).toEqual([]);
    });

    test("with uuid user ids, revokeAllForUser() matches the user in either case and refuses a number", async () =>
    {
        const { wiring } = recordedWiring({ session: { userIdType: SessionUserIdType.Uuid } });

        await wiring.withSession({ userId: ADA });
        await wiring.withSession({ userId: BOB });

        expect(await wiring.manager.revokeAllForUser(ADA.toUpperCase())).toBe(1);
        await FailureCapture.rejection(async () => await wiring.manager.revokeAllForUser(42), SessionUserIdError);
        expect(wiring.driver.storedRecords().map((record) => record.userId)).toEqual([BOB]);
    });
});

describe("SessionManager — pruneExpired()", () =>
{
    SessionTestWiring.installIsolation();

    test("deletes the sessions past their deadline or idle for the whole timeout, keeps every live one, and dispatches nothing", async () =>
    {
        const { wiring, recording } = recordedWiring();
        const idleTimeoutMs = wiring.settings.idleTimeoutMs;
        const live = await wiring.withSession({ userId: 42, lastActivityAt: Clock.now().minus({ milliseconds: idleTimeoutMs - 1 }) });

        await wiring.withSession({ userId: 42, expiresAt: Clock.now() });
        await wiring.withSession({ userId: null, lastActivityAt: Clock.now().minus({ milliseconds: idleTimeoutMs }) });

        expect(await wiring.manager.pruneExpired()).toBe(2);
        expect(wiring.driver.storedRecords().map((record) => record.id)).toEqual([live.record.id]);
        expect(recording.namesHeard()).toEqual([]);
    });

    test("stops between chunks once it is told to, leaving the rest for the next prune", async () =>
    {
        const { wiring } = recordedWiring({ pruneChunkSize: 2 });

        for (let index = 0; index < 5; index += 1)
        {
            await wiring.withSession({ expiresAt: Clock.now() });
        }

        let chunksAllowed = 2;

        expect(await wiring.manager.pruneExpired(() =>
        {
            chunksAllowed -= 1;

            return chunksAllowed === 0;
        })).toBe(4);
        expect(wiring.driver.storedRecords()).toHaveLength(1);
        expect(await wiring.manager.pruneExpired()).toBe(1);
    });
});

describe("SessionManager — no write inside a database transaction", () =>
{
    SessionTestWiring.installIsolation();

    /** Every write of the manager, with the operation its refusal names. */
    const WRITES: readonly (readonly [string, (manager: SessionManager) => Promise<unknown>])[] = [
        ["revoke a user's session", async (manager) => await manager.revokeForUser(42, ADA)],
        ["revoke a session", async (manager) => await manager.revoke(ADA)],
        ["revoke a user's sessions", async (manager) => await manager.revokeAllForUser(42)],
        ["revoke every session", async (manager) => await manager.revokeEverySession()],
        ["prune expired sessions", async (manager) => await manager.pruneExpired()],
    ];

    for (const connectionName of ["default", "archive"] as const)
    {
        test(`each write is refused inside a transaction on the ${connectionName === "default" ? "session's own" : "another"} connection, naming the operation, before any statement and with no event`, async () =>
        {
            const fakeDatabase = fakeDatabaseWithTwoConnections();
            const { wiring, recording } = recordedWiring({ databaseManager: fakeDatabase.manager });
            const seeded = await wiring.withSession({ userId: 42, expiresAt: Clock.now() });
            const connection = connectionName === "default" ? fakeDatabase.manager.connection() : fakeDatabase.manager.connection("archive");

            for (const [operation, write] of WRITES)
            {
                const refusal = await connection.transaction(async () =>
                {
                    return await FailureCapture.rejection(async () => await write(wiring.manager), SessionInTransactionError);
                });

                expect([operation, refusal.operation]).toEqual([operation, operation]);
                expect(refusal.message).toContain(`Cannot ${operation} inside a database transaction`);
            }

            expect(driverCalls(wiring)).toEqual([]);
            expect(wiring.driver.storedRecord(seeded.record.id)).toEqual(seeded.record);
            expect(recording.namesHeard()).toEqual([]);
        });
    }

    test("outside any transaction the same writes run", async () =>
    {
        const fakeDatabase = fakeDatabaseWithTwoConnections();
        const { wiring } = recordedWiring({ databaseManager: fakeDatabase.manager });

        await wiring.withSession({ userId: 42 });

        expect(await wiring.manager.revokeAllForUser(42)).toBe(1);
    });
});
