import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";

import { Auth } from "#voltis/modules/Auth/Auth";
import { EmailVerification } from "#voltis/modules/Auth/EmailVerification";
import { EmailTakenException } from "#voltis/modules/Auth/Exceptions/EmailTakenException";
import { MagicLinks } from "#voltis/modules/Auth/MagicLinks";
import { Passwords } from "#voltis/modules/Auth/Passwords";
import type { AuthUserId } from "#voltis/modules/Auth/Types/AuthUserId";
import { DatabaseManager } from "#voltis/modules/Database/DatabaseManager";
import { QueryExecutionError } from "#voltis/modules/Database/Errors/QueryExecutionError";
import { FailureCapture } from "#voltis/modules/Testing/Internal/Assertions/FailureCapture";
import { AuthLiveApp } from "#voltis/modules/Testing/Internal/Auth/AuthLiveApp";
import type { ComposedAuthLiveApp } from "#voltis/modules/Testing/Internal/Auth/AuthLiveApp";
import { AuthLiveStore, AuthLiveTable } from "#voltis/modules/Testing/Internal/Auth/AuthLiveStore";
import { SignedInLiveClient } from "#voltis/modules/Testing/Internal/Auth/SignedInLiveClient";
import { LiveApp } from "#voltis/modules/Testing/Internal/Database/LiveApp";
import { liveDatabaseTestsEnabled } from "#voltis/modules/Testing/Internal/Database/LiveDatabaseGate";
import { LiveDatabaseHarness } from "#voltis/modules/Testing/Internal/Database/LiveDatabaseHarness";
import { RolledBackTransaction } from "#voltis/modules/Testing/Internal/Database/RolledBackTransaction";
import type { SessionLiveAnswer } from "#voltis/modules/Testing/Internal/Session/SessionLiveApp";
import type { Application } from "#voltis/modules/System/Application";

/**
 * The users table on real Postgres, through the auth live app: what the
 * default suite can only script, since only the database decides it.
 * An address is one account whatever letter case it is typed in, or
 * whatever white space is around it, because the `email` column is
 * `citext` with a unique constraint: sign-up answers it as taken, sign-in
 * finds the one account, and the column refuses a second row the app
 * writes with its own SQL. Six sign-ups for one address, held at a lock
 * until all six insert at once, make one account and five answers that
 * the address is taken, never a server error.
 *
 * A user made with `Auth.createUser()` inside a read-write transaction
 * on the users table's connection is inserted in that transaction, so
 * when it rolls back no row is left for the address, no
 * `UserCreatedEvent` is dispatched, and the address can be signed up
 * with after.
 *
 * Deleting a user removes their reset links, magic links and
 * verification codes and revokes their sessions, whether the row is
 * retired or deleted. A row of the app's own that refers to the user
 * through a foreign key with no `ON DELETE` action makes the database
 * refuse a hard delete, at the statement or, when the key is deferred,
 * at the COMMIT, and then nothing is deleted, no session is revoked and
 * no event is dispatched.
 *
 * Runs only under the open gate (`bun run test:auth:live`); under
 * `test:all` every case skips and the hooks return before any socket.
 */

const liveTest = test.skipIf(liveDatabaseTestsEnabled() === false);
const harness = new LiveDatabaseHarness({ fileTag: "auth_users" });

/** The password every user here signs up with. */
const PASSWORD: string = "correct horse battery";

/** How long the six sign-ups may take to all be waiting on the users table's lock. */
const SIGN_UPS_WAITING_CEILING_MS: number = 15_000;

/** A served auth live app, with the client a case signs up and reads through. */
type ServedApp = {
    readonly app: ComposedAuthLiveApp;
    readonly application: Application;
    readonly store: AuthLiveStore;
};

/** Serves the auth live app, with every auth email written to the `log` mailer, inside the call that asks for it. */
async function serveApp(applicationName: string): Promise<ServedApp>
{
    const { app, application } = await AuthLiveApp.serve(harness, { applicationName: applicationName, mailer: null });

    return { app: app, application: application, store: new AuthLiveStore(harness) };
}

/**
 * Gives the user at `emailAddress`, whose id is `userId`, one of each
 * row a user can have in auth's tables of links and codes, through the
 * calls an app makes: a verification code, which needs an unverified
 * address, a reset link, and a magic link, which needs a verified one,
 * so the address is marked verified between the two.
 */
async function giveLinksAndCode(emailAddress: string, userId: string): Promise<void>
{
    await EmailVerification.send(await AuthLiveApp.userWithAddress(emailAddress));
    await Passwords.sendResetLink(emailAddress);
    await harness.adminExecute(`update ${harness.qualifiedName(AuthLiveTable.Users)} set email_verified_at = now() where id::text = $1`, [userId]);
    await MagicLinks.send(emailAddress);
}

/** How many rows of each of auth's tables of links and codes hold `userId`, in the order reset links, magic links, codes. */
async function linkAndCodeRowsOf(served: ServedApp, userId: string): Promise<readonly number[]>
{
    const counts: number[] = [];

    for (const table of [AuthLiveTable.ResetTokens, AuthLiveTable.MagicLinks, AuthLiveTable.VerificationCodes])
    {
        counts.push((await served.store.rowsOfUser(table, userId)).length);
    }

    return counts;
}

/** Each `UserDeletedEvent` the app dispatched, as its user's id and whether it was retired. */
function deletedEvents(served: ServedApp): readonly (readonly [unknown, unknown])[]
{
    return AuthLiveApp.eventsIn(served.app.eventsFile)
        .filter((event) => event.name === "UserDeletedEvent")
        .map((event) => [event.fields["userId"], event.fields["wasRetired"]] as const);
}

/** The user's id each `UserCreatedEvent` the app dispatched carries. */
function createdEventUserIds(served: ServedApp): readonly unknown[]
{
    return AuthLiveApp.eventsIn(served.app.eventsFile)
        .filter((event) => event.name === "UserCreatedEvent")
        .map((event) => event.fields["userId"]);
}

/** The app's own table of orders, each referring to its user through a foreign key with no `ON DELETE` action, written as `referenceClause` says. */
async function createOrdersTable(referenceClause: string): Promise<void>
{
    await harness.adminExecuteRaw(
        `create table ${harness.qualifiedName("orders")} (id bigint generated always as identity primary key, ` +
        `user_id bigint not null references ${harness.qualifiedName(AuthLiveTable.Users)} (id) ${referenceClause})`
    );
}

/** The validation errors a `422` answer carried, by field. */
function fieldErrorsOf(answer: SessionLiveAnswer): unknown
{
    return JSON.parse(answer.body).errors;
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

describe("one account for each address, whatever its letter case", () =>
{
    LiveApp.installTeardown();

    /** Spellings of `ada@example.test` that the `citext` column holds to be the same address once trimmed. */
    const OTHER_SPELLINGS: readonly (readonly [string, string])[] = [
        ["in capitals", "ADA@EXAMPLE.TEST"],
        ["in mixed case", "Ada@Example.Test"],
        ["with spaces around it", "  ada@example.test  "],
        ["in capitals, with a tab and a line break around it", "\tADA@example.test\n"],
    ];

    liveTest.each(OTHER_SPELLINGS)("a sign-up with the address %s, once it has an account, is answered as taken on the email field, and adds no row", async (_label, spelling) =>
    {
        const served = await serveApp("voltis-live-auth-users-taken");

        await SignedInLiveClient.signedUp(served.application, "ada@example.test", PASSWORD, { firstName: "Ada" });

        const secondSignUp = await new SignedInLiveClient(served.application).send("POST", "/sign-up", {
            json: { email: spelling, password: PASSWORD, firstName: "Impostor" },
        });

        expect(secondSignUp.status).toBe(422);
        expect(fieldErrorsOf(secondSignUp)).toEqual({ email: [EmailTakenException.MESSAGE] });
        expect((await served.store.rowsOf(AuthLiveTable.Users)).map((row) => [row["email"], row["first_name"]])).toEqual([["ada@example.test", "Ada"]]);
    });

    liveTest.each(OTHER_SPELLINGS)("a sign-in with the address %s signs in to the one account, which keeps the spelling it was made with", async (_label, spelling) =>
    {
        const served = await serveApp("voltis-live-auth-users-sign-in");
        const ada = await SignedInLiveClient.signedUp(served.application, "Ada@example.test", PASSWORD, { firstName: "Ada" });
        const client = new SignedInLiveClient(served.application);

        const signedIn = await client.send("POST", "/sign-in", { json: { email: spelling, password: PASSWORD } });
        const me = await client.send("GET", "/me");

        expect(signedIn.status).toBe(200);
        expect(JSON.parse(signedIn.body)).toEqual({ id: ada.userId });
        expect(SignedInLiveClient.whoAmIOf(me)).toEqual({
            user: { id: ada.userId, email: "Ada@example.test" },
            impersonator: null,
            isAuthenticated: true,
            isImpersonating: false,
        });
    });

    liveTest("the email column itself refuses a second row for the address in another letter case, so a row the app writes with its own SQL cannot make a second account either", async () =>
    {
        const served = await serveApp("voltis-live-auth-users-column");

        await SignedInLiveClient.signedUp(served.application, "ada@example.test", PASSWORD, { firstName: "Ada" });

        const refusal = await FailureCapture.rejection(async () => await harness.adminExecute(
            `insert into ${harness.qualifiedName(AuthLiveTable.Users)} (email, first_name) values ($1, 'Impostor')`,
            ["ADA@EXAMPLE.TEST"]
        ));

        expect(String(refusal)).toContain("duplicate key value violates unique constraint");
        expect(String(refusal)).toContain("users_email");
        expect(await served.store.rowCount(AuthLiveTable.Users)).toBe(1);
    });

    liveTest("six sign-ups for one address in different spellings, held until all six insert at once, make one account: one 201, five answers that the address is taken, and no server error", async () =>
    {
        const applicationName = "voltis-live-auth-users-race";
        const served = await serveApp(applicationName);
        const spellings = ["ada@example.test", "ADA@EXAMPLE.TEST", "Ada@Example.Test", " ada@example.test", "ada@example.test ", "aDA@example.TEST"];
        const clients = spellings.map(() => new SignedInLiveClient(served.application));

        // Each starts its session first, so the six requests below reach
        // nothing but the users table at once.
        await Promise.all(clients.map(async (client) => await client.fetchCsrfToken()));

        // Every insert waits on this hold, so all six are in flight
        // together when it is let go.
        const held = await served.store.holdTable(AuthLiveTable.Users);

        try
        {
            const signUps = clients.map((client, index) => client.send("POST", "/sign-up", {
                json: { email: spellings[index], password: PASSWORD, firstName: `Racer ${index}` },
            }));
            const answers = await held.releaseWhenAllWait(applicationName, signUps, SIGN_UPS_WAITING_CEILING_MS);

            expect(answers.map((answer) => answer.status).sort()).toEqual([201, 422, 422, 422, 422, 422]);
            expect(answers.filter((answer) => answer.status === 422).map(fieldErrorsOf))
                .toEqual(Array.from({ length: 5 }, () => ({ email: [EmailTakenException.MESSAGE] })));
            expect(await served.store.rowCount(AuthLiveTable.Users)).toBe(1);
            expect(AuthLiveApp.eventsIn(served.app.eventsFile).filter((event) => event.name === "UserCreatedEvent")).toHaveLength(1);
        }
        finally
        {
            await held.release();
        }
    }, SIGN_UPS_WAITING_CEILING_MS + 15_000);
});

describe("a user created inside a transaction that rolls back", () =>
{
    LiveApp.installTeardown();

    liveTest("Auth.createUser() inside a read-write transaction on the users table's connection joins it, so its rollback leaves no row for the address and no UserCreatedEvent, and a sign-up with the address after makes the one account", async () =>
    {
        const served = await serveApp("voltis-live-auth-users-rolled-back");
        const database = await served.application.container.resolve(DatabaseManager);

        // The fixture's users table names no connection, so it is on the
        // app's default one, whose transaction the call joins.
        const seenInside = await RolledBackTransaction.run(database, database.defaultConnectionName(), async (transaction) =>
        {
            const createdId = await AuthLiveApp.createUser({ email: "ada@example.test", password: PASSWORD });
            const rowsSeenBySession = await transaction.select(`select id::text as id, email from ${harness.qualifiedName(AuthLiveTable.Users)}`);

            return {
                createdId: String(createdId),
                bySession: rowsSeenBySession.map((row) => [row["id"], row["email"]]),
                byAnotherConnection: await served.store.rowCount(AuthLiveTable.Users),
                eventsDispatched: AuthLiveApp.eventsIn(served.app.eventsFile).map((event) => event.name),
            };
        });

        expect(seenInside.bySession).toEqual([[seenInside.createdId, "ada@example.test"]]);
        expect([seenInside.byAnotherConnection, seenInside.eventsDispatched]).toEqual([0, []]);
        expect(await served.store.rowCount(AuthLiveTable.Users)).toBe(0);
        expect(createdEventUserIds(served)).toEqual([]);

        const signUpAfter = await new SignedInLiveClient(served.application).send("POST", "/sign-up", {
            json: { email: "ada@example.test", password: PASSWORD, firstName: "Ada" },
        });

        expect(signUpAfter.status).toBe(201);

        const signedUpId = String(JSON.parse(signUpAfter.body).id);

        expect((await served.store.rowsOf(AuthLiveTable.Users)).map((row) => [String(row["id"]), row["email"]])).toEqual([[signedUpId, "ada@example.test"]]);
        // A `bigint` key small enough to be exact reads as a number in the event.
        expect(createdEventUserIds(served)).toEqual([Number(signedUpId)]);
    });
});

describe("deleting a user", () =>
{
    LiveApp.installTeardown();

    liveTest.each([
        ["retired, as the table's soft deletes make the default", {}, true],
        ["deleted with { hardDelete: true }", { hardDelete: true }, false],
    ] as const)("a user %s loses their reset link, magic link and verification code and every session, and another user keeps theirs", async (_label, options, isRetired) =>
    {
        const served = await serveApp("voltis-live-auth-users-delete");
        const ada = await SignedInLiveClient.signedUp(served.application, "ada@example.test", PASSWORD, { firstName: "Ada" });
        const grace = await SignedInLiveClient.signedUp(served.application, "grace@example.test", PASSWORD, { firstName: "Grace" });

        await giveLinksAndCode("ada@example.test", ada.userId);
        await giveLinksAndCode("grace@example.test", grace.userId);

        expect([await linkAndCodeRowsOf(served, ada.userId), await served.store.sessionCountOf(ada.userId)]).toEqual([[1, 1, 1], 1]);

        expect(await Auth.deleteUser(ada.userId as AuthUserId, options)).toBe(true);

        const [adaRow] = await served.store.rowsOfUser(AuthLiveTable.Users, ada.userId);

        expect(adaRow === undefined ? "gone" : adaRow["deleted_at"] === null ? "live" : "retired").toBe(isRetired ? "retired" : "gone");
        expect([await linkAndCodeRowsOf(served, ada.userId), await served.store.sessionCountOf(ada.userId)]).toEqual([[0, 0, 0], 0]);
        expect([await linkAndCodeRowsOf(served, grace.userId), await served.store.sessionCountOf(grace.userId)]).toEqual([[1, 1, 1], 1]);
        // The event carries the id as the users table hands it back: a `bigint`
        // key small enough to be exact reads as a number.
        expect(deletedEvents(served)).toEqual([[Number(ada.userId), isRetired]]);
    });

    liveTest("a hard delete the database refuses, because a row of the app's own refers to the user with no ON DELETE action, deletes nothing: the row, the links, the code and the session all stay, and no event is dispatched", async () =>
    {
        const served = await serveApp("voltis-live-auth-users-refused");
        const ada = await SignedInLiveClient.signedUp(served.application, "ada@example.test", PASSWORD, { firstName: "Ada" });

        await giveLinksAndCode("ada@example.test", ada.userId);
        await createOrdersTable("");
        await harness.adminExecute(`insert into ${harness.qualifiedName("orders")} (user_id) values ($1)`, [ada.userId]);

        const refusal = await FailureCapture.rejection(
            async () => await Auth.deleteUser(ada.userId as AuthUserId, { hardDelete: true }),
            QueryExecutionError
        );

        expect(refusal.sqlState).toBe("23503");
        expect(refusal.message).toContain("orders_user_id_fkey");
        expect((await served.store.rowsOfUser(AuthLiveTable.Users, ada.userId)).map((row) => row["deleted_at"])).toEqual([null]);
        // The rows the foreign keys of auth's tables deleted with the user's
        // row came back with the statement's rollback.
        expect([await linkAndCodeRowsOf(served, ada.userId), await served.store.sessionCountOf(ada.userId)]).toEqual([[1, 1, 1], 1]);
        expect(deletedEvents(served)).toEqual([]);
    });

    liveTest("a hard delete refused at the COMMIT, by a deferred foreign key of the app's own, deletes nothing, revokes no session and dispatches no event, since all of that waits for the delete to stand", async () =>
    {
        const served = await serveApp("voltis-live-auth-users-deferred");
        const ada = await SignedInLiveClient.signedUp(served.application, "ada@example.test", PASSWORD, { firstName: "Ada" });

        await giveLinksAndCode("ada@example.test", ada.userId);
        await createOrdersTable("deferrable initially deferred");
        await harness.adminExecute(`insert into ${harness.qualifiedName("orders")} (user_id) values ($1)`, [ada.userId]);

        const refusal = await FailureCapture.rejection(
            async () => await Auth.deleteUser(ada.userId as AuthUserId, { hardDelete: true }),
            QueryExecutionError
        );

        expect(refusal.sqlState).toBe("23503");
        expect(await served.store.rowsOfUser(AuthLiveTable.Users, ada.userId)).toHaveLength(1);
        expect([await linkAndCodeRowsOf(served, ada.userId), await served.store.sessionCountOf(ada.userId)]).toEqual([[1, 1, 1], 1]);
        expect(deletedEvents(served)).toEqual([]);
    });

    liveTest("retiring a user a row of the app's own still refers to is not refused, since the row stays: the app's row is left as it was, and the links, the code and the sessions go", async () =>
    {
        const served = await serveApp("voltis-live-auth-users-retire-referred");
        const ada = await SignedInLiveClient.signedUp(served.application, "ada@example.test", PASSWORD, { firstName: "Ada" });

        await giveLinksAndCode("ada@example.test", ada.userId);
        await createOrdersTable("");
        await harness.adminExecute(`insert into ${harness.qualifiedName("orders")} (user_id) values ($1)`, [ada.userId]);

        expect(await Auth.deleteUser(ada.userId as AuthUserId)).toBe(true);

        const orders = await harness.adminExecute(`select user_id::text as user_id from ${harness.qualifiedName("orders")}`);

        expect(orders.rows.map((row) => row["user_id"])).toEqual([ada.userId]);
        expect((await served.store.rowsOfUser(AuthLiveTable.Users, ada.userId))[0]?.["deleted_at"]).not.toBeNull();
        expect([await linkAndCodeRowsOf(served, ada.userId), await served.store.sessionCountOf(ada.userId)]).toEqual([[0, 0, 0], 0]);
        expect(deletedEvents(served)).toEqual([[Number(ada.userId), true]]);
    });
});
