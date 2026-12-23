import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";

import type { DriverConnection } from "#voltis/modules/Database/Drivers/DriverConnection";
import { Duration } from "#voltis/modules/DateTime/Duration";
import { AuthLiveApp } from "#voltis/modules/Testing/Internal/Auth/AuthLiveApp";
import { AuthLiveStore, AuthLiveTable } from "#voltis/modules/Testing/Internal/Auth/AuthLiveStore";
import { SignedInLiveClient } from "#voltis/modules/Testing/Internal/Auth/SignedInLiveClient";
import { LiveApp } from "#voltis/modules/Testing/Internal/Database/LiveApp";
import { LiveDatabaseHarness } from "#voltis/modules/Testing/Internal/Database/LiveDatabaseHarness";
import { liveDatabaseTestsEnabled } from "#voltis/modules/Testing/Internal/Database/LiveDatabaseGate";

/**
 * `AuthLiveStore` reads auth's tables as the server holds them, counts a
 * user's sessions, moves a row's own times, writes a user's address,
 * retires a user or deletes their row with plain SQL, and holds rows or
 * a whole table locked from a transaction of its own (`HeldAuthRows`).
 * Every auth live case judged by the database's clock ages a row
 * through it, and every case about requests made at once lines them up
 * at a lock through it. A store that moved the wrong rows, or a hold
 * that let a request through early, would let such a case pass against
 * a state it never reached.
 *
 * Runs only under the open gate (`bun run test:auth:live`).
 */

const liveTest = test.skipIf(liveDatabaseTestsEnabled() === false);
const harness = new LiveDatabaseHarness({ fileTag: "auth_live_store" });

/** A served auth live app with Ada signed up, and the store over its schema. */
async function appWithAda(applicationName: string): Promise<{ readonly store: AuthLiveStore; readonly client: SignedInLiveClient; readonly adaId: string }>
{
    const { application } = await AuthLiveApp.serve(harness, { applicationName: applicationName, mailer: null });
    const { client, userId } = await SignedInLiveClient.signedUp(application, "ada@example.test", "correct horse battery");

    return { store: new AuthLiveStore(harness), client: client, adaId: userId };
}

/** The one reset link's two times, in milliseconds since the epoch, as the server computes them. */
async function resetLinkTimes(): Promise<{ readonly createdMs: number; readonly expiresMs: number }>
{
    const [row] = (await harness.adminExecute(
        "select (extract(epoch from created_at) * 1000)::float8 as created_ms, (extract(epoch from expires_at) * 1000)::float8 as expires_ms "
        + `from ${harness.qualifiedName(AuthLiveTable.ResetTokens)}`
    )).rows;

    return { createdMs: Number(row?.["created_ms"]), expiresMs: Number(row?.["expires_ms"]) };
}

/** Locks the user's row from `connection`, outside any transaction, and answers how many rows it locked once it has the lock. */
async function lockedUsersRowCount(connection: DriverConnection, userId: string): Promise<number>
{
    const result = await connection.execute({
        text: `select id from ${harness.qualifiedName(AuthLiveTable.Users)} where id::text = $1 for update`,
        parameters: [userId],
    });

    return result.rows.length;
}

/** Runs `work` over a connection of its own named `applicationName` in `pg_stat_activity`, and closes it afterwards. */
async function withNamedConnection<ResultType>(applicationName: string, work: (connection: DriverConnection) => Promise<ResultType>): Promise<ResultType>
{
    const connection = await harness.openConnection({ applicationName: applicationName });

    try
    {
        return await work(connection);
    }
    finally
    {
        await connection.close();
    }
}

beforeAll(async () =>
{
    if (liveDatabaseTestsEnabled() === false)
    {
        return;
    }

    await harness.start();
});

beforeEach(async () =>
{
    if (liveDatabaseTestsEnabled() === false)
    {
        return;
    }

    await harness.resetOwnSchemas();
});

afterAll(async () =>
{
    await harness.stop();
});

describe("AuthLiveStore", () =>
{
    LiveApp.installTeardown();

    liveTest("reads the users table as the server holds it: the row, the count, and a user by address", async () =>
    {
        const { store, adaId } = await appWithAda("voltis-live-auth-store-read");

        expect(await store.rowCount(AuthLiveTable.Users)).toBe(1);
        // The admin connection hands an int8 back as its digits.
        expect((await store.userByEmail("ada@example.test"))?.["id"]).toBe(adaId);
        expect(await store.userByEmail("nobody@example.test")).toBeNull();
        expect((await store.rowsOf(AuthLiveTable.Users)).map((row) => row["first_name"])).toEqual(["Ada"]);
    });

    liveTest("ageRowsOf() moves the named times of a user's rows back by the age given, and no other user's", async () =>
    {
        const { store, client, adaId } = await appWithAda("voltis-live-auth-store-age");

        await client.send("POST", "/password/forgot", { json: { email: "ada@example.test" } });

        const before = await resetLinkTimes();
        const moved = await store.ageRowsOf(AuthLiveTable.ResetTokens, adaId, ["created_at", "expires_at"], Duration.ofHours(1));
        const after = await resetLinkTimes();
        const notMoved = await store.ageRowsOf(AuthLiveTable.ResetTokens, "999999", ["expires_at"], Duration.ofHours(1));

        expect(moved).toBe(1);
        expect(notMoved).toBe(0);
        expect([before.createdMs - after.createdMs, before.expiresMs - after.expiresMs])
            .toEqual([Duration.ofHours(1).toMilliseconds(), Duration.ofHours(1).toMilliseconds()]);
    });

    liveTest("ageRowsOf() on the users table matches the user by its own id, and refuses a call that names no column", async () =>
    {
        const { store, adaId } = await appWithAda("voltis-live-auth-store-users");

        expect(await store.ageRowsOf(AuthLiveTable.Users, adaId, ["created_at"], Duration.ofDays(1))).toBe(1);
        await expect(store.ageRowsOf(AuthLiveTable.Users, adaId, [], Duration.ofDays(1))).rejects.toThrow("was given no column to move");
    });

    liveTest("rowsOfUser() reads the rows of the one user given, and no other user's", async () =>
    {
        const { store, client, adaId } = await appWithAda("voltis-live-auth-store-rows-of");

        await client.send("POST", "/sign-up", { json: { email: "grace@example.test", password: "correct horse battery", firstName: "Grace" } });
        await client.send("POST", "/password/forgot", { json: { email: "ada@example.test" } });
        await client.send("POST", "/password/forgot", { json: { email: "grace@example.test" } });

        expect(await store.rowCount(AuthLiveTable.ResetTokens)).toBe(2);
        expect((await store.rowsOfUser(AuthLiveTable.ResetTokens, adaId)).map((row) => [row["user_id"], row["email"]])).toEqual([[adaId, "ada@example.test"]]);
        // A users row is matched by its own id.
        expect((await store.rowsOfUser(AuthLiveTable.Users, adaId)).map((row) => row["email"])).toEqual(["ada@example.test"]);
    });

    liveTest("rowsOfUser() on the sessions table reads the sessions signed in as the user, one for each", async () =>
    {
        const { application } = await AuthLiveApp.serve(harness, { applicationName: "voltis-live-auth-store-sessions", mailer: null });
        const store = new AuthLiveStore(harness);
        const { userId: adaId } = await SignedInLiveClient.signedUp(application, "ada@example.test", "correct horse battery");

        expect(await store.rowsOfUser(AuthLiveTable.Sessions, adaId)).toHaveLength(1);

        await SignedInLiveClient.signedIn(application, "ada@example.test", "correct horse battery");

        expect((await store.rowsOfUser(AuthLiveTable.Sessions, adaId)).map((row) => row["user_id"])).toEqual([adaId, adaId]);
    });

    liveTest("sessionCountOf() counts the sessions signed in as the user, and none for a user with none", async () =>
    {
        const { application } = await AuthLiveApp.serve(harness, { applicationName: "voltis-live-auth-store-session-count", mailer: null });
        const store = new AuthLiveStore(harness);
        const { userId: adaId } = await SignedInLiveClient.signedUp(application, "ada@example.test", "correct horse battery");

        await SignedInLiveClient.signedIn(application, "ada@example.test", "correct horse battery");

        expect([await store.sessionCountOf(adaId), await store.sessionCountOf("999999")]).toEqual([2, 0]);
    });

    liveTest("moveUserAddress() writes the user's address with a plain UPDATE, which leaves the user's links where they were", async () =>
    {
        const { store, client, adaId } = await appWithAda("voltis-live-auth-store-move");

        await client.send("POST", "/password/forgot", { json: { email: "ada@example.test" } });
        await store.moveUserAddress(adaId, "ada-moved@example.test");

        expect((await store.userByEmail("ada-moved@example.test"))?.["id"]).toBe(adaId);
        expect((await store.rowsOf(AuthLiveTable.ResetTokens)).map((row) => [row["user_id"], row["email"]])).toEqual([[adaId, "ada@example.test"]]);
    });

    liveTest("retireUser() sets the user's deleted_at with a plain UPDATE, which leaves the user's links where they were", async () =>
    {
        const { store, client, adaId } = await appWithAda("voltis-live-auth-store-retire");

        await client.send("POST", "/password/forgot", { json: { email: "ada@example.test" } });
        await store.retireUser(adaId);

        expect((await store.userByEmail("ada@example.test"))?.["deleted_at"]).not.toBeNull();
        expect(await store.rowCount(AuthLiveTable.ResetTokens)).toBe(1);
    });

    liveTest("deleteUserRow() deletes the user's row with a plain DELETE, which leaves their session's row and takes their links with it", async () =>
    {
        const { store, client, adaId } = await appWithAda("voltis-live-auth-store-delete");

        await client.send("POST", "/password/forgot", { json: { email: "ada@example.test" } });
        await store.deleteUserRow(adaId);

        expect(await store.rowsOfUser(AuthLiveTable.Users, adaId)).toEqual([]);
        expect([await store.sessionCountOf(adaId), await store.rowCount(AuthLiveTable.ResetTokens)]).toEqual([1, 0]);
    });

    liveTest("moveUserAddress(), retireUser() and deleteUserRow() fail loud for an id no row has, rather than change nothing", async () =>
    {
        const { store } = await appWithAda("voltis-live-auth-store-no-user");

        await expect(store.moveUserAddress("999999", "nobody@example.test")).rejects.toThrow("changed 0 rows, not one");
        await expect(store.retireUser("999999")).rejects.toThrow("changed 0 rows, not one");
        await expect(store.deleteUserRow("999999")).rejects.toThrow("deleted 0 rows, not one");
    });

    liveTest("holdRowsOf() keeps the user's row locked, so a statement that locks it waits until the hold is released", async () =>
    {
        const { store, adaId } = await appWithAda("voltis-live-auth-store-hold");
        const held = await store.holdRowsOf(AuthLiveTable.Users, adaId);

        try
        {
            const lockedCount = await withNamedConnection("voltis-live-auth-store-waiter", async (connection) =>
            {
                const waitingLock = lockedUsersRowCount(connection, adaId);

                // Waiting on a lock is the proof the statement has not
                // got the row: it can only go on once the hold ends. The
                // hold is released before the connection closes, either way.
                try
                {
                    await held.waitForWaiters("voltis-live-auth-store-waiter", 1);
                }
                finally
                {
                    await held.release();
                }

                return await waitingLock;
            });

            expect([held.heldRowCount, lockedCount]).toEqual([1, 1]);
        }
        finally
        {
            await held.release();
        }
    });

    liveTest("holdRowsOf() refuses to hold when no row is the user's, since nothing would wait behind it", async () =>
    {
        const { store } = await appWithAda("voltis-live-auth-store-hold-none");

        await expect(store.holdRowsOf(AuthLiveTable.ResetTokens, "999999")).rejects.toThrow("locked none, so nothing would wait behind the hold");
    });

    liveTest("holdTable() keeps the table locked against writes, so an insert waits until the hold is released, while a read goes on", async () =>
    {
        const { store } = await appWithAda("voltis-live-auth-store-hold-table");
        const held = await store.holdTable(AuthLiveTable.Users);

        try
        {
            let rowsReadWhileHeld: number | null = null;
            const insertedCount = await withNamedConnection("voltis-live-auth-store-table-waiter", async (connection) =>
            {
                const waitingInsert = connection.execute({
                    text: `insert into ${harness.qualifiedName(AuthLiveTable.Users)} (email, first_name) values ($1, 'Grace')`,
                    parameters: ["grace@example.test"],
                });

                // The insert waits on the lock, and a read is answered
                // meanwhile. The hold is released before the connection
                // closes, either way.
                try
                {
                    await held.waitForWaiters("voltis-live-auth-store-table-waiter", 1);
                    rowsReadWhileHeld = await store.rowCount(AuthLiveTable.Users);
                }
                finally
                {
                    await held.release();
                }

                return (await waitingInsert).affectedCount;
            });

            expect([held.heldRowCount, rowsReadWhileHeld, insertedCount, await store.rowCount(AuthLiveTable.Users)]).toEqual([0, 1, 1, 2]);
        }
        finally
        {
            await held.release();
        }
    });

    liveTest("releaseWhenAllWait() lets the requests go on once every one waits on the lock, and answers each in the order given", async () =>
    {
        const { store, adaId } = await appWithAda("voltis-live-auth-store-release-all");
        const held = await store.holdRowsOf(AuthLiveTable.Users, adaId);

        try
        {
            const answers = await withNamedConnection("voltis-live-auth-store-queued", async (first) =>
                await withNamedConnection("voltis-live-auth-store-queued", async (second) =>
                    await held.releaseWhenAllWait("voltis-live-auth-store-queued", [
                        lockedUsersRowCount(first, adaId).then((count) => `first locked ${count}`),
                        lockedUsersRowCount(second, adaId).then((count) => `second locked ${count}`),
                    ])
                )
            );

            expect(answers).toEqual(["first locked 1", "second locked 1"]);
        }
        finally
        {
            await held.release();
        }
    });

    liveTest("releaseWhenAllWait() releases the hold before it throws, when the requests do not all come to wait within its limit", async () =>
    {
        const { store, adaId } = await appWithAda("voltis-live-auth-store-release-late");
        const held = await store.holdRowsOf(AuthLiveTable.Users, adaId);

        try
        {
            // A request that never reaches the lock: nothing ever waits.
            await expect(held.releaseWhenAllWait("voltis-live-auth-store-release-late", [Promise.resolve("never waited")], 200))
                .rejects.toThrow("1 connection(s) of 'voltis-live-auth-store-release-late' wait on a lock");

            // The hold is gone: the row locks at once.
            expect(await withNamedConnection("voltis-live-auth-store-after", async (connection) => await lockedUsersRowCount(connection, adaId))).toBe(1);
        }
        finally
        {
            await held.release();
        }
    });
});
