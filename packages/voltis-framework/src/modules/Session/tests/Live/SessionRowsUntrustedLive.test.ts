import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";

import { Instant } from "#voltis/modules/DateTime/Instant";
import { SessionUserIdType } from "#voltis/modules/Session/Enums/SessionUserIdType";
import { SessionToken } from "#voltis/modules/Session/Internal/SessionToken";
import type { SessionRecord } from "#voltis/modules/Session/Types/SessionRecord";
import { liveDatabaseTestsEnabled } from "#voltis/modules/Testing/Internal/Database/LiveDatabaseGate";
import { LiveDatabaseHarness } from "#voltis/modules/Testing/Internal/Database/LiveDatabaseHarness";
import { LiveSessionStore } from "#voltis/modules/Testing/Internal/Session/LiveSessionStore";

/**
 * Rows edited by hand, or written by other code, read through the
 * database driver: every field is checked to its domain, and a row that
 * fails reads as unreadable, naming the field, or is left out of a list,
 * by the reads a request makes and by the two reads another module makes
 * of a set of sessions. It is never an error, since an error on load
 * would sign the visitor out and could not be told from a store that is
 * down, and never a session, since a field outside its domain cannot be
 * trusted to mean what the session would take it to.
 *
 * Runs only under the open gate (`bun run test:session:live`); under
 * `test:all` every case skips and the hooks return before any socket.
 */

const liveTest = test.skipIf(liveDatabaseTestsEnabled() === false);
const harness = new LiveDatabaseHarness({ fileTag: "session_rows_untrusted" });

const NOW: Instant = Instant.fromIso("2026-11-16T12:00:00.000Z");

let store: LiveSessionStore | null = null;

function openStore(): LiveSessionStore
{
    if (store === null)
    {
        throw new Error("The live session store was not opened.");
    }

    return store;
}

/** A live session of user 42, created through the driver. */
async function createdSession(): Promise<SessionRecord>
{
    const record: SessionRecord = {
        id: Bun.randomUUIDv7(),
        tokenHash: SessionToken.issue().hash,
        userId: 42,
        values: { "cart.coupon": "SPRING" },
        ipAddress: "203.0.113.7",
        userAgent: "Mozilla/5.0",
        createdAt: NOW.minus({ hours: 1 }),
        lastActivityAt: NOW.minus({ minutes: 1 }),
        expiresAt: NOW.plus({ days: 30 }),
    };

    await openStore().driver.create(record);

    return record;
}

/** Edits `record`'s row by hand through the admin connection: `assignment` is the SQL `set` clause. */
async function editByHand(record: SessionRecord, assignment: string): Promise<void>
{
    await harness.adminExecute(`update ${openStore().qualifiedTable()} set ${assignment} where id = $1`, [record.id]);
}

beforeAll(async () =>
{
    if (liveDatabaseTestsEnabled() === false)
    {
        return;
    }

    await harness.start();
    store = await LiveSessionStore.open(harness, { applicationName: "voltis-live-session-rows", userIdType: SessionUserIdType.Bigint });
});

beforeEach(async () =>
{
    await store?.empty();
});

afterAll(async () =>
{
    await store?.close();
    await harness.stop();
});

/** A field edited by hand, and the field the driver names on reading it. */
const HOSTILE_EDITS: readonly { readonly label: string; readonly assignment: string; readonly field: string }[] = [
    { label: "a deadline of infinity", assignment: "expires_at = 'infinity'", field: "expires_at" },
    { label: "a creation of minus infinity", assignment: "created_at = '-infinity'", field: "created_at" },
    { label: "a last activity of infinity", assignment: "last_activity_at = 'infinity'", field: "last_activity_at" },
    { label: "a user id past 2^53, which no number holds exactly", assignment: "user_id = 9007199254740993", field: "user_id" },
    { label: "a payload that is an array", assignment: "payload = '[1, 2]'::jsonb", field: "payload" },
    { label: "a payload that is a string", assignment: "payload = '\"text\"'::jsonb", field: "payload" },
    { label: "a payload that is a JSON null", assignment: "payload = 'null'::jsonb", field: "payload" },
];

describe("rows edited by hand", () =>
{
    for (const edit of HOSTILE_EDITS)
    {
        liveTest(`${edit.label} reads as unreadable, naming ${edit.field}, and the row is left out of the user's device list`, async () =>
        {
            const edited = await createdSession();
            const untouched = await createdSession();

            await editByHand(edited, edit.assignment);

            expect(await openStore().driver.find(edited.tokenHash)).toEqual({ outcome: "unreadable", field: edit.field });
            expect((await openStore().driver.listForUser(42, NOW, NOW.minus({ days: 7 }))).map((record) => record.id)).toEqual([untouched.id]);
        });
    }

    liveTest("a user id edited past 2^53 leaves the row out of findLiveOwnersByIds() and findLiveByIds(), so neither read answers that session as live", async () =>
    {
        const edited = await createdSession();
        const untouched = await createdSession();
        const askedFor = [edited.id, untouched.id];

        await editByHand(edited, "user_id = 9007199254740993");

        expect((await openStore().driver.findLiveOwnersByIds(askedFor, NOW, NOW.minus({ days: 7 }))).map((owner) => owner.id)).toEqual([untouched.id]);
        expect((await openStore().driver.findLiveByIds(askedFor, NOW, NOW.minus({ days: 7 }))).map((record) => record.id)).toEqual([untouched.id]);
    });

    liveTest("a token hash edited to another length, which the lookup is by, finds no session at all", async () =>
    {
        const edited = await createdSession();

        await editByHand(edited, "token_hash = 'short'");

        expect(await openStore().driver.find(edited.tokenHash)).toEqual({ outcome: "none" });
        expect(await openStore().driver.find("short")).toEqual({ outcome: "unreadable", field: "token_hash" });
    });

    liveTest("a payload edited to hold a __proto__ key reads with that key dropped, the other values kept, and no prototype touched", async () =>
    {
        const edited = await createdSession();

        await editByHand(edited, `payload = '{"__proto__": {"admin": true}, "cart.coupon": "SPRING"}'::jsonb`);

        const found = await openStore().driver.find(edited.tokenHash);
        const values = found.outcome === "found" ? found.record.values : null;

        expect(found.outcome).toBe("found");
        expect(Object.entries(values ?? {})).toEqual([["cart.coupon", "SPRING"]]);
        expect(Object.getPrototypeOf(values)).toBe(Object.prototype);
        expect(({} as Record<string, unknown>)["admin"]).toBeUndefined();
    });
});
