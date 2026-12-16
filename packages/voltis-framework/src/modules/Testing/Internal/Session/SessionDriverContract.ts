import { describe, expect } from "bun:test";

import { Instant } from "#voltis/modules/DateTime/Instant";
import type { SessionDriver } from "#voltis/modules/Session/Contracts/SessionDriver";
import { SessionUserIdType } from "#voltis/modules/Session/Enums/SessionUserIdType";
import { SessionToken } from "#voltis/modules/Session/Internal/SessionToken";
import type { SessionRecord } from "#voltis/modules/Session/Types/SessionRecord";
import type { SessionSave } from "#voltis/modules/Session/Types/SessionSave";
import type { SessionUserId } from "#voltis/modules/Session/Types/SessionUserId";
import type { ContractTestFunction } from "#voltis/modules/Testing/Internal/Database/DriverConnectionContract";
import type { PlainDataValue } from "#voltis/modules/Utilities/PlainDataCodec/Types/PlainDataValue";

export type SessionDriverContractContext = {
    /** Names the driver under contract in the describe block. */
    readonly describeLabel: string;

    /** The plain `test` for an in-memory run, or a gated one for a live run. */
    readonly test: ContractTestFunction;

    /** The `user_id` type the driver's store holds. */
    readonly userIdType: SessionUserIdType;

    /** A driver over an empty store: every case starts from no sessions. */
    createDriver(): Promise<SessionDriver>;
};

/** A fixed moment the contract's times are measured from, inside every store's range. */
const NOW: Instant = Instant.fromIso("2026-11-16T12:00:00.000Z");

const ONE_HOUR_MS: number = 60 * 60 * 1000;

const ONE_DAY_MS: number = 24 * ONE_HOUR_MS;

/** Lock owners, each a uuid, as the lifecycle's are and as the `lock_owner` column holds. */
const OWNER: string = "0197a77e-2000-7000-8000-000000000001";

const FIRST_OWNER: string = "0197a77e-2000-7000-8000-000000000002";

const SECOND_OWNER: string = "0197a77e-2000-7000-8000-000000000003";

const STALE_OWNER: string = "0197a77e-2000-7000-8000-000000000004";

const STRANGER: string = "0197a77e-2000-7000-8000-000000000005";

/** The idle timeout the listing and pruning cases judge by. */
const IDLE_TIMEOUT_MS: number = 7 * ONE_DAY_MS;

const IDLE_SINCE: Instant = NOW.minus({ milliseconds: IDLE_TIMEOUT_MS });

/** Values in every shape a session holds, the framework's own key among them. */
const STORED_VALUES: Readonly<Record<string, PlainDataValue>> = {
    "cart.items": [{ sku: "A-1", quantity: 2 }, { sku: "B-7", quantity: 1, note: null }],
    "cart.coupon": "SPRING",
    "profile.greeting": "Gr\u00FC\u00DFe \u{1F642} \u05E9\u05DC\u05D5\u05DD",
    "profile.flags": { beta: true, ratio: 0.25 },
    "$csrf_token": "token-value",
};

/**
 * Holds a session driver to what the session needs of its store, case by
 * case. Both drivers run it: the in-memory one in the unit tier, and the
 * database one in the live tier, so the fake can never drift from the
 * store it stands in for.
 *
 * The cases that matter most for security are the fence (a request's
 * write applies only while the session still holds the ID the request
 * loaded it by) and the user filters (a revocation for one user never
 * reaches another's session).
 */
export function runSessionDriverContract(context: SessionDriverContractContext): void
{
    const { test } = context;
    const firstUser = userIdFor(context.userIdType, 1);
    const secondUser = userIdFor(context.userIdType, 2);

    describe(`${context.describeLabel} — the session driver contract`, () =>
    {
        test("a created session is found by the hash of its ID, with every field as it was stored", async () =>
        {
            const driver = await context.createDriver();
            const record = sessionRecord({ userId: firstUser, ipAddress: "203.0.113.9", userAgent: "Mozilla/5.0" });

            await driver.create(record);

            const finding = await driver.find(record.tokenHash);

            expect(finding.outcome).toBe("found");

            if (finding.outcome !== "found")
            {
                throw new Error("unreachable: the outcome is pinned above");
            }

            expect(finding.record.id).toBe(record.id);
            expect(finding.record.tokenHash).toBe(record.tokenHash);
            expect(finding.record.userId).toBe(record.userId);
            expect(finding.record.values).toEqual(STORED_VALUES);
            expect(finding.record.ipAddress).toBe("203.0.113.9");
            expect(finding.record.userAgent).toBe("Mozilla/5.0");
            expect(finding.record.createdAt.equals(record.createdAt)).toBe(true);
            expect(finding.record.lastActivityAt.equals(record.lastActivityAt)).toBe(true);
            expect(finding.record.expiresAt.equals(record.expiresAt)).toBe(true);
        });

        test("a hash no session holds finds none, and a guest's session is found with no user", async () =>
        {
            const driver = await context.createDriver();
            const guest = sessionRecord({ userId: null });

            await driver.create(guest);

            expect((await driver.find(SessionToken.issue().hash)).outcome).toBe("none");
            expect(await recordFoundBy(driver, guest.tokenHash)).toMatchObject({ id: guest.id, userId: null });
        });

        test("a save removes the keys named and merges the changed ones, leaving every other key as it was", async () =>
        {
            const driver = await context.createDriver();
            const record = sessionRecord({ userId: firstUser });

            await driver.create(record);

            const outcome = await driver.save(saveFor(record, {
                removedKeys: ["cart.coupon", "key.never.stored"],
                changedValues: { "cart.items": [], "notice.status": "Saved" },
            }));

            expect(outcome).toEqual({ outcome: "applied" });
            expect((await recordFoundBy(driver, record.tokenHash)).values).toEqual({
                "cart.items": [],
                "profile.greeting": STORED_VALUES["profile.greeting"],
                "profile.flags": STORED_VALUES["profile.flags"],
                "$csrf_token": "token-value",
                "notice.status": "Saved",
            });
        });

        test("a save writes the activity, the address and the user agent it is given", async () =>
        {
            const driver = await context.createDriver();
            const record = sessionRecord({ userId: firstUser, ipAddress: "198.51.100.1", userAgent: "old" });
            const later = NOW.plus({ minutes: 5 });

            await driver.create(record);
            await driver.save({ ...saveFor(record), lastActivityAt: later, ipAddress: null, userAgent: "new" });

            const stored = await recordFoundBy(driver, record.tokenHash);

            expect(stored.lastActivityAt.equals(later)).toBe(true);
            expect(stored.ipAddress).toBeNull();
            expect(stored.userAgent).toBe("new");
        });

        test("a save that rotates the ID, sets the user and moves the deadline makes all three changes, and the old hash finds nothing", async () =>
        {
            const driver = await context.createDriver();
            const guest = sessionRecord({ userId: null });
            const rotated = SessionToken.issue();
            const newDeadline = NOW.plus({ days: 30 });

            await driver.create(guest);
            await driver.save({
                ...saveFor(guest),
                token: { change: "rotated", tokenHash: rotated.hash },
                user: { change: "set", userId: firstUser },
                deadline: { change: "moved", expiresAt: newDeadline },
            });

            expect((await driver.find(guest.tokenHash)).outcome).toBe("none");

            const stored = await recordFoundBy(driver, rotated.hash);

            expect(stored.id).toBe(guest.id);
            expect(stored.userId).toBe(firstUser);
            expect(stored.expiresAt.equals(newDeadline)).toBe(true);
        });

        test("a save can clear the user, leaving a session with none", async () =>
        {
            const driver = await context.createDriver();
            const record = sessionRecord({ userId: firstUser });

            await driver.create(record);
            await driver.save({ ...saveFor(record), user: { change: "set", userId: null } });

            expect((await recordFoundBy(driver, record.tokenHash)).userId).toBeNull();
        });

        test("a save made with the hash the session held before a rotation writes nothing, since that request no longer holds the session", async () =>
        {
            const driver = await context.createDriver();
            const record = sessionRecord({ userId: firstUser });
            const rotated = SessionToken.issue();

            await driver.create(record);
            await driver.save({ ...saveFor(record), token: { change: "rotated", tokenHash: rotated.hash } });

            const staleSave = await driver.save(saveFor(record, { changedValues: { "cart.coupon": "WRITTEN-BY-A-STALE-REQUEST" } }));

            expect(staleSave).toEqual({ outcome: "superseded" });
            expect((await recordFoundBy(driver, rotated.hash)).values["cart.coupon"]).toBe("SPRING");
        });

        test("two saves made with the same loaded hash on different keys both stand", async () =>
        {
            const driver = await context.createDriver();
            const record = sessionRecord({ userId: firstUser });

            await driver.create(record);
            await driver.save(saveFor(record, { changedValues: { "first.request": 1 } }));
            await driver.save(saveFor(record, { changedValues: { "second.request": 2 } }));

            const values = (await recordFoundBy(driver, record.tokenHash)).values;

            expect(values["first.request"]).toBe(1);
            expect(values["second.request"]).toBe(2);
        });

        test("a touch applies while the session holds the loaded hash, and writes nothing once it does not", async () =>
        {
            const driver = await context.createDriver();
            const record = sessionRecord({ userId: firstUser });
            const touchedAt = NOW.plus({ minutes: 1 });

            await driver.create(record);

            expect(await driver.touch(record.id, record.tokenHash, { at: touchedAt, ipAddress: "192.0.2.1", userAgent: "agent" })).toEqual({ outcome: "applied" });
            expect((await recordFoundBy(driver, record.tokenHash)).lastActivityAt.equals(touchedAt)).toBe(true);

            const rotated = SessionToken.issue();

            await driver.save({
                ...saveFor(record),
                lastActivityAt: touchedAt,
                ipAddress: "192.0.2.1",
                userAgent: "agent",
                token: { change: "rotated", tokenHash: rotated.hash },
            });

            expect(await driver.touch(record.id, record.tokenHash, { at: NOW.plus({ hours: 1 }), ipAddress: null, userAgent: null })).toEqual({ outcome: "superseded" });

            const afterStaleTouch = await recordFoundBy(driver, rotated.hash);

            expect(afterStaleTouch.lastActivityAt.equals(touchedAt)).toBe(true);
            expect(afterStaleTouch.ipAddress).toBe("192.0.2.1");
        });

        test("deleteById() removes a session whatever ID it holds, which is how a sign-out ends one another request rotated", async () =>
        {
            const driver = await context.createDriver();
            const record = sessionRecord({ userId: firstUser });
            const rotated = SessionToken.issue();

            await driver.create(record);
            await driver.save({ ...saveFor(record), token: { change: "rotated", tokenHash: rotated.hash } });

            expect((await driver.find(rotated.hash)).outcome).toBe("found");
            expect(await driver.deleteById(record.id)).toBe(1);
            expect((await driver.find(rotated.hash)).outcome).toBe("none");
            expect(await driver.deleteById(record.id)).toBe(0);
        });

        test("deleteUnlessReplacedOrLocked() deletes a session that still holds the loaded hash and has no lease, and answers 0 once it is gone", async () =>
        {
            const driver = await context.createDriver();
            const record = sessionRecord({ userId: firstUser });

            await driver.create(record);

            expect(await driver.deleteUnlessReplacedOrLocked(record.id, record.tokenHash, null, NOW)).toBe(1);
            expect((await driver.find(record.tokenHash)).outcome).toBe("none");
            expect(await driver.deleteUnlessReplacedOrLocked(record.id, record.tokenHash, null, NOW)).toBe(0);
        });

        test("deleteUnlessReplacedOrLocked() leaves a session another request gave a new ID, which deleteById() would have ended", async () =>
        {
            const driver = await context.createDriver();
            const record = sessionRecord({ userId: firstUser });
            const rotated = SessionToken.issue();

            await driver.create(record);
            await driver.save({ ...saveFor(record), token: { change: "rotated", tokenHash: rotated.hash } });

            expect(await driver.deleteUnlessReplacedOrLocked(record.id, record.tokenHash, null, NOW)).toBe(0);
            expect((await driver.find(rotated.hash)).outcome).toBe("found");
        });

        test("deleteUnlessReplacedOrLocked() leaves a session another owner holds the lease of, until the lease lapses", async () =>
        {
            const driver = await context.createDriver();
            const record = sessionRecord({ userId: firstUser });
            const leaseEnds = NOW.plus({ seconds: 30 });

            await driver.create(record);
            await driver.acquireLock(record.id, record.tokenHash, FIRST_OWNER, NOW, leaseEnds);

            expect(await driver.deleteUnlessReplacedOrLocked(record.id, record.tokenHash, null, NOW.plus({ seconds: 29 }))).toBe(0);
            expect(await driver.deleteUnlessReplacedOrLocked(record.id, record.tokenHash, SECOND_OWNER, NOW.plus({ seconds: 29 }))).toBe(0);
            expect((await driver.find(record.tokenHash)).outcome).toBe("found");
            expect(await driver.deleteUnlessReplacedOrLocked(record.id, record.tokenHash, null, leaseEnds)).toBe(1);
        });

        test("deleteUnlessReplacedOrLocked() deletes a session whose lease the caller holds itself, naming its owner in either case", async () =>
        {
            const driver = await context.createDriver();
            const record = sessionRecord({ userId: firstUser });

            await driver.create(record);
            await driver.acquireLock(record.id, record.tokenHash, OWNER, NOW, NOW.plus({ seconds: 30 }));

            await expect(driver.deleteUnlessReplacedOrLocked(record.id, record.tokenHash, "not-a-uuid", NOW)).rejects.toThrow("invalid input syntax for type uuid");
            expect(await driver.deleteUnlessReplacedOrLocked(record.id, record.tokenHash, OWNER.toUpperCase(), NOW)).toBe(1);
            expect((await driver.find(record.tokenHash)).outcome).toBe("none");
        });

        test("a session revoked while a request ran is never stored again by that request's save or touch", async () =>
        {
            const driver = await context.createDriver();
            const record = sessionRecord({ userId: firstUser });

            await driver.create(record);
            await driver.deleteById(record.id);

            expect(await driver.save(saveFor(record, { changedValues: { "cart.coupon": "BACK-FROM-THE-DEAD" } }))).toEqual({ outcome: "superseded" });
            expect(await driver.touch(record.id, record.tokenHash, { at: NOW, ipAddress: null, userAgent: null })).toEqual({ outcome: "superseded" });
            expect((await driver.find(record.tokenHash)).outcome).toBe("none");
        });

        test("listForUser() lists one user's live sessions, most recently used first, and none of another user's", async () =>
        {
            const driver = await context.createDriver();
            const older = sessionRecord({ userId: firstUser, lastActivityAt: NOW.minus({ hours: 3 }) });
            const newest = sessionRecord({ userId: firstUser, lastActivityAt: NOW.minus({ minutes: 1 }) });
            const middle = sessionRecord({ userId: firstUser, lastActivityAt: NOW.minus({ hours: 1 }) });
            const otherUsers = sessionRecord({ userId: secondUser, lastActivityAt: NOW });
            const guest = sessionRecord({ userId: null, lastActivityAt: NOW });

            for (const record of [older, newest, middle, otherUsers, guest])
            {
                await driver.create(record);
            }

            const listed = await driver.listForUser(firstUser, NOW, IDLE_SINCE);

            expect(listed.map((record) => record.id)).toEqual([newest.id, middle.id, older.id]);
        });

        test("listForUser() leaves out a session at its absolute deadline and one unused for exactly the idle timeout, and keeps each a millisecond inside", async () =>
        {
            const driver = await context.createDriver();
            const atDeadline = sessionRecord({ userId: firstUser, expiresAt: NOW });
            const justBeforeDeadline = sessionRecord({ userId: firstUser, expiresAt: NOW.plus({ milliseconds: 1 }) });
            const idleExactly = sessionRecord({ userId: firstUser, lastActivityAt: IDLE_SINCE });
            const idleAlmost = sessionRecord({ userId: firstUser, lastActivityAt: IDLE_SINCE.plus({ milliseconds: 1 }) });

            for (const record of [atDeadline, justBeforeDeadline, idleExactly, idleAlmost])
            {
                await driver.create(record);
            }

            const listedIds = (await driver.listForUser(firstUser, NOW, IDLE_SINCE)).map((record) => record.id);

            expect(listedIds.toSorted()).toEqual([justBeforeDeadline.id, idleAlmost.id].toSorted());
        });

        test("findLiveOwnersByIds() answers each live session named with its user, a guest's with none, and leaves out an id no session has", async () =>
        {
            const driver = await context.createDriver();
            const firstUsers = sessionRecord({ userId: firstUser });
            const secondUsers = sessionRecord({ userId: secondUser });
            const guest = sessionRecord({ userId: null });
            const notAskedFor = sessionRecord({ userId: firstUser });

            for (const record of [firstUsers, secondUsers, guest, notAskedFor])
            {
                await driver.create(record);
            }

            const owners = await driver.findLiveOwnersByIds([firstUsers.id, secondUsers.id, guest.id, Bun.randomUUIDv7()], NOW, IDLE_SINCE);
            const userIdBySessionId = new Map(owners.map((owner) => [owner.id, owner.userId]));

            expect(owners).toHaveLength(3);
            expect(String(userIdBySessionId.get(firstUsers.id))).toBe(String(firstUser));
            expect(String(userIdBySessionId.get(secondUsers.id))).toBe(String(secondUser));
            expect(userIdBySessionId.get(guest.id)).toBeNull();
            expect(userIdBySessionId.has(notAskedFor.id)).toBe(false);
        });

        test("findLiveOwnersByIds() and findLiveByIds() leave out a session at its absolute deadline and one unused for exactly the idle timeout, as a listing does", async () =>
        {
            const driver = await context.createDriver();
            const atDeadline = sessionRecord({ userId: firstUser, expiresAt: NOW });
            const justBeforeDeadline = sessionRecord({ userId: firstUser, expiresAt: NOW.plus({ milliseconds: 1 }) });
            const idleExactly = sessionRecord({ userId: firstUser, lastActivityAt: IDLE_SINCE });
            const idleAlmost = sessionRecord({ userId: firstUser, lastActivityAt: IDLE_SINCE.plus({ milliseconds: 1 }) });
            const everyId = [atDeadline.id, justBeforeDeadline.id, idleExactly.id, idleAlmost.id];

            for (const record of [atDeadline, justBeforeDeadline, idleExactly, idleAlmost])
            {
                await driver.create(record);
            }

            const liveOwnerIds = (await driver.findLiveOwnersByIds(everyId, NOW, IDLE_SINCE)).map((owner) => owner.id);
            const liveRecordIds = (await driver.findLiveByIds(everyId, NOW, IDLE_SINCE)).map((record) => record.id);

            expect(liveOwnerIds.toSorted()).toEqual([justBeforeDeadline.id, idleAlmost.id].toSorted());
            expect(liveRecordIds.toSorted()).toEqual([justBeforeDeadline.id, idleAlmost.id].toSorted());
        });

        test("findLiveByIds() answers each live session named as its whole record, with its stored values, and a deleted one is left out", async () =>
        {
            const driver = await context.createDriver();
            const kept = sessionRecord({ userId: firstUser });
            const deleted = sessionRecord({ userId: firstUser });

            await driver.create(kept);
            await driver.create(deleted);
            await driver.deleteById(deleted.id);

            const records = await driver.findLiveByIds([kept.id, deleted.id], NOW, IDLE_SINCE);

            expect(records).toHaveLength(1);
            expect(records[0]?.id).toBe(kept.id);
            expect(records[0]?.tokenHash).toBe(kept.tokenHash);
            expect(records[0]?.values).toEqual(STORED_VALUES);
        });

        test("a read of no session ids answers none, from either read", async () =>
        {
            const driver = await context.createDriver();

            await driver.create(sessionRecord({ userId: firstUser }));

            expect(await driver.findLiveOwnersByIds([], NOW, IDLE_SINCE)).toEqual([]);
            expect(await driver.findLiveByIds([], NOW, IDLE_SINCE)).toEqual([]);
        });

        test("sessions with the same last activity are listed in the order of their ids", async () =>
        {
            const driver = await context.createDriver();
            const sameMoment = NOW.minus({ minutes: 2 });
            const records = [sessionRecord({ userId: firstUser, lastActivityAt: sameMoment }), sessionRecord({ userId: firstUser, lastActivityAt: sameMoment })];

            for (const record of records)
            {
                await driver.create(record);
            }

            expect((await driver.listForUser(firstUser, NOW, IDLE_SINCE)).map((record) => record.id)).toEqual(records.map((record) => record.id).toSorted());
        });

        test("deleteByIdForUser() deletes the session only when it belongs to the user named", async () =>
        {
            const driver = await context.createDriver();
            const firstUsersSession = sessionRecord({ userId: firstUser });
            const guest = sessionRecord({ userId: null });

            await driver.create(firstUsersSession);
            await driver.create(guest);

            expect(await driver.deleteByIdForUser(firstUsersSession.id, secondUser)).toBe(0);
            expect(await driver.deleteByIdForUser(guest.id, secondUser)).toBe(0);
            expect((await driver.find(firstUsersSession.tokenHash)).outcome).toBe("found");
            expect((await driver.find(guest.tokenHash)).outcome).toBe("found");
            expect(await driver.deleteByIdForUser(firstUsersSession.id, firstUser)).toBe(1);
            expect((await driver.find(firstUsersSession.tokenHash)).outcome).toBe("none");
        });

        test("deleteById() deletes any session by its id, and answers 0 for an id no session has", async () =>
        {
            const driver = await context.createDriver();
            const record = sessionRecord({ userId: firstUser });

            await driver.create(record);

            expect(await driver.deleteById(sessionRecord({ userId: null }).id)).toBe(0);
            expect(await driver.deleteById(record.id)).toBe(1);
            expect((await driver.find(record.tokenHash)).outcome).toBe("none");
        });

        test("a session id is matched in either case, as its uuid column matches it: deleting by it, by it for its user, and sparing it", async () =>
        {
            const driver = await context.createDriver();
            const deletedById = sessionRecord({ userId: firstUser });
            const deletedForUser = sessionRecord({ userId: firstUser });
            const spared = sessionRecord({ userId: firstUser });
            const revoked = sessionRecord({ userId: firstUser });

            for (const record of [deletedById, deletedForUser, spared, revoked])
            {
                await driver.create(record);
            }

            expect(await driver.deleteById(deletedById.id.toUpperCase())).toBe(1);
            expect(await driver.deleteByIdForUser(deletedForUser.id.toUpperCase(), firstUser)).toBe(1);
            expect(await driver.deleteForUser(firstUser, spared.id.toUpperCase())).toBe(1);
            expect((await driver.find(spared.tokenHash)).outcome).toBe("found");
            expect((await driver.find(revoked.tokenHash)).outcome).toBe("none");
        });

        test("deleteForUser() deletes a user's sessions, sparing the one named and never touching another user's or a guest's", async () =>
        {
            const driver = await context.createDriver();
            const spared = sessionRecord({ userId: firstUser });
            const revokedOne = sessionRecord({ userId: firstUser });
            const revokedTwo = sessionRecord({ userId: firstUser });
            const otherUsers = sessionRecord({ userId: secondUser });
            const guest = sessionRecord({ userId: null });

            for (const record of [spared, revokedOne, revokedTwo, otherUsers, guest])
            {
                await driver.create(record);
            }

            expect(await driver.deleteForUser(firstUser, spared.id)).toBe(2);
            expect((await driver.find(spared.tokenHash)).outcome).toBe("found");
            expect((await driver.find(revokedOne.tokenHash)).outcome).toBe("none");
            expect((await driver.find(otherUsers.tokenHash)).outcome).toBe("found");
            expect((await driver.find(guest.tokenHash)).outcome).toBe("found");
            expect(await driver.deleteForUser(firstUser, null)).toBe(1);
            expect((await driver.find(spared.tokenHash)).outcome).toBe("none");
        });

        test("deleteEverySession() deletes every user's sessions and every guest's, and answers how many", async () =>
        {
            const driver = await context.createDriver();
            const records = [sessionRecord({ userId: firstUser }), sessionRecord({ userId: secondUser }), sessionRecord({ userId: null })];

            for (const record of records)
            {
                await driver.create(record);
            }

            expect(await driver.deleteEverySession()).toBe(3);

            for (const record of records)
            {
                expect((await driver.find(record.tokenHash)).outcome).toBe("none");
            }

            expect(await driver.deleteEverySession()).toBe(0);
        });

        test("deleteExpired() deletes sessions at or past either deadline, answers how many, and leaves the live ones", async () =>
        {
            const driver = await context.createDriver();
            const atDeadline = sessionRecord({ userId: firstUser, expiresAt: NOW });
            const pastDeadline = sessionRecord({ userId: null, expiresAt: NOW.minus({ days: 1 }) });
            const idleExactly = sessionRecord({ userId: secondUser, lastActivityAt: IDLE_SINCE });
            const live = sessionRecord({ userId: firstUser, expiresAt: NOW.plus({ milliseconds: 1 }), lastActivityAt: IDLE_SINCE.plus({ milliseconds: 1 }) });

            for (const record of [atDeadline, pastDeadline, idleExactly, live])
            {
                await driver.create(record);
            }

            expect(await driver.deleteExpired(NOW, IDLE_SINCE, () => false)).toBe(3);
            expect((await driver.find(live.tokenHash)).outcome).toBe("found");
            expect(await driver.deleteExpired(NOW, IDLE_SINCE, () => false)).toBe(0);
        });

        test("a prune asked to stop at once still finishes the chunk it began", async () =>
        {
            const driver = await context.createDriver();
            const due = [sessionRecord({ userId: null, expiresAt: NOW }), sessionRecord({ userId: null, expiresAt: NOW })];

            for (const record of due)
            {
                await driver.create(record);
            }

            expect(await driver.deleteExpired(NOW, IDLE_SINCE, () => true)).toBe(2);
        });

        test("a session's lease is taken by one owner at a time, handing back the session as stored, until it lapses", async () =>
        {
            const driver = await context.createDriver();
            const record = sessionRecord({ userId: firstUser });
            const leaseEnds = NOW.plus({ seconds: 30 });

            await driver.create(record);

            const taken = await driver.acquireLock(record.id, record.tokenHash, FIRST_OWNER, NOW, leaseEnds);

            expect(taken.outcome).toBe("acquired");
            expect(taken.outcome === "acquired" ? taken.record.values : null).toEqual(STORED_VALUES);
            expect(await driver.acquireLock(record.id, record.tokenHash, SECOND_OWNER, NOW.plus({ seconds: 29 }), leaseEnds)).toEqual({ outcome: "unavailable" });
            expect((await driver.acquireLock(record.id, record.tokenHash, SECOND_OWNER, leaseEnds, leaseEnds.plus({ seconds: 30 }))).outcome).toBe("acquired");
        });

        test("a lease is refused to a request that no longer holds the session's ID", async () =>
        {
            const driver = await context.createDriver();
            const record = sessionRecord({ userId: firstUser });

            await driver.create(record);
            await driver.save({ ...saveFor(record), token: { change: "rotated", tokenHash: SessionToken.issue().hash } });

            expect(await driver.acquireLock(record.id, record.tokenHash, STALE_OWNER, NOW, NOW.plus({ seconds: 30 }))).toEqual({ outcome: "unavailable" });
        });

        test("a lock owner must be a uuid, as the lock_owner column holds: one that is not is refused on taking and releasing, and one in upper case is the same owner", async () =>
        {
            const driver = await context.createDriver();
            const record = sessionRecord({ userId: null });
            const leaseEnds = NOW.plus({ seconds: 30 });

            await driver.create(record);

            await expect(driver.acquireLock(record.id, record.tokenHash, "not-a-uuid", NOW, leaseEnds)).rejects.toThrow("invalid input syntax for type uuid");
            await expect(driver.releaseLock(record.id, "not-a-uuid")).rejects.toThrow("invalid input syntax for type uuid");
            expect((await driver.acquireLock(record.id, record.tokenHash, OWNER, NOW, leaseEnds)).outcome).toBe("acquired");
            expect(await driver.releaseLock(record.id, OWNER.toUpperCase())).toEqual({ outcome: "released" });
        });

        test("only the owner's release frees a lease, after which another owner can take it", async () =>
        {
            const driver = await context.createDriver();
            const record = sessionRecord({ userId: firstUser });
            const leaseEnds = NOW.plus({ seconds: 30 });

            await driver.create(record);
            await driver.acquireLock(record.id, record.tokenHash, OWNER, NOW, leaseEnds);

            expect(await driver.releaseLock(record.id, STRANGER)).toEqual({ outcome: "not-held" });
            expect(await driver.acquireLock(record.id, record.tokenHash, STRANGER, NOW, leaseEnds)).toEqual({ outcome: "unavailable" });
            expect(await driver.releaseLock(record.id, OWNER)).toEqual({ outcome: "released" });
            expect(await driver.releaseLock(record.id, OWNER)).toEqual({ outcome: "not-held" });
            expect((await driver.acquireLock(record.id, record.tokenHash, STRANGER, NOW, leaseEnds)).outcome).toBe("acquired");
        });

        test("a user id is matched as the column compares it", async () =>
        {
            const driver = await context.createDriver();
            const record = sessionRecord({ userId: firstUser });

            await driver.create(record);

            const spelling = context.userIdType === SessionUserIdType.Uuid ? String(firstUser).toUpperCase() : firstUser;

            expect((await driver.listForUser(spelling, NOW, IDLE_SINCE)).map((listed) => listed.id)).toEqual([record.id]);
            expect(await driver.deleteForUser(spelling, null)).toBe(1);
        });
    });
}

/** A user id of the store's type: a `bigint` past 2^32, or a uuid. */
function userIdFor(userIdType: SessionUserIdType, index: number): SessionUserId
{
    return userIdType === SessionUserIdType.Uuid
        ? `0193c2a1-8f3e-7c2a-9b1d-${String(index).padStart(12, "0")}`
        : 5_000_000_000 + index;
}

/** A session that is live at `NOW` unless the case says otherwise, with a fresh id and ID. */
function sessionRecord(overrides: {
    readonly userId: SessionUserId | null;
    readonly ipAddress?: string | null;
    readonly userAgent?: string | null;
    readonly lastActivityAt?: Instant;
    readonly expiresAt?: Instant;
}): SessionRecord
{
    return {
        id: Bun.randomUUIDv7(),
        tokenHash: SessionToken.issue().hash,
        userId: overrides.userId,
        values: STORED_VALUES,
        ipAddress: overrides.ipAddress ?? null,
        userAgent: overrides.userAgent ?? null,
        createdAt: NOW.minus({ days: 1 }),
        lastActivityAt: overrides.lastActivityAt ?? NOW.minus({ minutes: 10 }),
        expiresAt: overrides.expiresAt ?? NOW.plus({ days: 29 }),
    };
}

/** A save of `record` that changes nothing but what `overrides` names. */
function saveFor(
    record: SessionRecord,
    overrides: { readonly removedKeys?: readonly string[]; readonly changedValues?: Readonly<Record<string, PlainDataValue>> } = {}
): SessionSave
{
    return {
        sessionId: record.id,
        loadedTokenHash: record.tokenHash,
        removedKeys: overrides.removedKeys ?? [],
        changedValues: overrides.changedValues ?? {},
        token: { change: "unchanged" },
        user: { change: "unchanged" },
        deadline: { change: "unchanged" },
        lastActivityAt: record.lastActivityAt,
        ipAddress: record.ipAddress,
        userAgent: record.userAgent,
    };
}

async function recordFoundBy(driver: SessionDriver, tokenHash: string): Promise<SessionRecord>
{
    const finding = await driver.find(tokenHash);

    if (finding.outcome !== "found")
    {
        throw new Error(`Expected a stored session for the hash, and the driver answered ${finding.outcome}.`);
    }

    return finding.record;
}
