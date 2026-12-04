import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";

import { Duration } from "@voltis/modules/DateTime/Duration";
import { AuthLiveApp } from "@voltis/modules/Testing/Internal/Auth/AuthLiveApp";
import { AuthLiveStore, AuthLiveTable } from "@voltis/modules/Testing/Internal/Auth/AuthLiveStore";
import { SignedInLiveClient } from "@voltis/modules/Testing/Internal/Auth/SignedInLiveClient";
import { LiveApp } from "@voltis/modules/Testing/Internal/Database/LiveApp";
import { LiveDatabaseHarness } from "@voltis/modules/Testing/Internal/Database/LiveDatabaseHarness";
import { liveDatabaseTestsEnabled } from "@voltis/modules/Testing/Internal/Database/LiveDatabaseGate";

/**
 * `AuthLiveStore` reads auth's tables as the server holds them and moves
 * a row's own times, which is how every auth live case judged by the
 * database's clock ages a link or a code instead of waiting. A store
 * that moved the wrong rows, or the wrong amount, would let a case
 * about an expiry pass against a row that never expired.
 *
 * Runs only under the open gate (`bun run test:auth:live`).
 */

const liveTest = test.skipIf(liveDatabaseTestsEnabled() === false);
const harness = new LiveDatabaseHarness({ fileTag: "auth_live_store" });

/** A served auth live app with Ada signed up, and the store over its schema. */
async function appWithAda(applicationName: string): Promise<{ readonly store: AuthLiveStore; readonly client: SignedInLiveClient; readonly adaId: string }>
{
    const { application } = await AuthLiveApp.serve(harness, { applicationName: applicationName, mailer: null });
    const client = new SignedInLiveClient(application);
    const signedUp = await client.send("POST", "/sign-up", { json: { email: "ada@example.test", password: "correct horse battery", firstName: "Ada" } });

    return { store: new AuthLiveStore(harness), client: client, adaId: JSON.parse(signedUp.body).id as string };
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

    await harness.resetFileSchemas();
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
        expect(store.ageRowsOf(AuthLiveTable.Users, adaId, [], Duration.ofDays(1))).rejects.toThrow("was given no column to move");
    });
});
