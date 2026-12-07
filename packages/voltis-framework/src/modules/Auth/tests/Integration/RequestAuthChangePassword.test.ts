import { describe, expect, test } from "bun:test";
import { AuthTransactionRefusal } from "@voltis/modules/Auth/Enums/AuthTransactionRefusal";
import { PasswordChangeReason } from "@voltis/modules/Auth/Enums/PasswordChangeReason";
import { AuthInTransactionError } from "@voltis/modules/Auth/Errors/AuthInTransactionError";
import { InvalidAuthOptionError } from "@voltis/modules/Auth/Errors/InvalidAuthOptionError";
import { UnusablePasswordError } from "@voltis/modules/Auth/Errors/UnusablePasswordError";
import { PasswordChangedEvent } from "@voltis/modules/Auth/Events/PasswordChangedEvent";
import { IncorrectPasswordException } from "@voltis/modules/Auth/Exceptions/IncorrectPasswordException";
import type { ChangePasswordInput } from "@voltis/modules/Auth/Types/ChangePasswordInput";
import type { ChangePasswordOptions } from "@voltis/modules/Auth/Types/ChangePasswordOptions";
import { Duration } from "@voltis/modules/DateTime/Duration";
import type { HttpResponse } from "@voltis/modules/Http/HttpResponse";
import type { RouteContext } from "@voltis/modules/Http/Routing/Types/RouteHandler";
import { SessionFrameworkKeys } from "@voltis/modules/Session/Internal/SessionFrameworkKeys";
import { SessionLockMiddleware } from "@voltis/modules/Session/Middleware/SessionLockMiddleware";
import type { SessionRecord } from "@voltis/modules/Session/Types/SessionRecord";
import { AuthStatementAnswers } from "@voltis/modules/Testing/Internal/Auth/AuthStatementAnswers";
import { AuthTestWiring } from "@voltis/modules/Testing/Internal/Auth/AuthTestWiring";
import type { AuthTestWiringOptions } from "@voltis/modules/Testing/Internal/Auth/AuthTestWiring";
import type { SignedInClient } from "@voltis/modules/Testing/Internal/Auth/SignedInClient";
import { TestUsersTable } from "@voltis/modules/Testing/Internal/Auth/TestUsersTable";
import type { FakeOrmStatement } from "@voltis/modules/Testing/Internal/Database/FakeOrmDatabase";

/**
 * `context.auth.changePassword()`, through a route behind the web
 * group, as a signed-in user's account page calls it. A change of
 * password is what a person does when they suspect someone else knows
 * it, so it must end every other session while keeping the one that
 * made the change, and must never overwrite a password another request
 * set a moment before.
 *
 * The cases pin who may call it (a guest is answered 401, a call inside
 * a transaction is refused before any password is checked), the one
 * hash verification of the current password, the write guarded by the
 * hash that was verified, the session's lock taken before the write and
 * held to the save, the session's new id and the stamp it goes on
 * under, the other sessions ended only when asked, and the event. The
 * fake database evaluates no UPDATE, so a case scripts the stamp
 * Postgres answers the write with, and the live tier shows the race
 * between two requests against Postgres itself.
 */

const PASSWORD = "correct horse battery staple";

const NEW_PASSWORD = "a passphrase nobody has used before";

const ADA = "ada@example.test";

/** The stamp the database gives a user when a write asks it for a new one, as the text of a UUID. */
const REPLACED_STAMP = "0b5e8a63-2f4d-4c1a-9e77-3d2c1b0a9f8e";

/** What the change-password route is posted, as untyped JSON. */
type ChangePasswordRequestBody = {
    readonly currentPassword: unknown;
    readonly password: unknown;
    readonly options?: unknown;
};

AuthTestWiring.installIsolation();

/** Answers who the request is signed in as, behind the auth group. */
function showSignedInUser(context: RouteContext): HttpResponse
{
    return context.response.json({ id: String(TestUsersTable.rowOf(context.user).id) });
}

/**
 * Changes the signed-in user's password with what was posted. It sits
 * in the web group but not the auth group, so a guest is refused by the
 * call itself.
 */
async function changePasswordAsPosted(context: RouteContext): Promise<HttpResponse>
{
    const body = await context.request.json<ChangePasswordRequestBody>();

    await context.auth.changePassword(
        { currentPassword: body.currentPassword, password: body.password } as ChangePasswordInput,
        body.options as ChangePasswordOptions | undefined
    );

    return context.response.noContent();
}

/**
 * Holds Ada, id 1, in the wiring's fake database with a hash of
 * `PASSWORD`, registers the routes the cases send requests to, and
 * answers the hash her row holds. The hash made for it is not counted.
 */
async function holdAda(wiring: AuthTestWiring): Promise<string>
{
    const storedHash = await wiring.hashes.make(PASSWORD);

    wiring.database.hold(TestUsersTable.TABLE_NAME, [TestUsersTable.heldRow({ passwordHash: storedHash })]);
    wiring.signInRoute();
    wiring.authRoute("GET", "/me", showSignedInUser);
    wiring.webRoute("POST", "/change-password", changePasswordAsPosted);
    wiring.hashes.resetCounts();

    return storedHash;
}

/** A wiring that holds Ada, with the routes the cases send requests to. */
async function wiringWithAda(options: AuthTestWiringOptions = {}): Promise<AuthTestWiring>
{
    const wiring = await AuthTestWiring.create(options);

    await holdAda(wiring);

    return wiring;
}

/** A client signed in as Ada, with the id of the session row its sign-in stored. */
async function signedInAda(wiring: AuthTestWiring): Promise<{ readonly client: SignedInClient; readonly sessionId: string }>
{
    const knownSessionIds = new Set(wiring.sessionStore.storedRecords().map((record) => record.id));
    const client = await wiring.signedInClient(ADA, PASSWORD);
    const newSession = wiring.sessionStore.storedRecords().find((record) => knownSessionIds.has(record.id) === false && String(record.userId) === "1");

    if (newSession === undefined)
    {
        throw new Error("The sign-in stored no session for Ada.");
    }

    return { client: client, sessionId: newSession.id };
}

/** The stored session with `sessionId`. Fails loud when the store holds none. */
function storedSession(wiring: AuthTestWiring, sessionId: string): SessionRecord
{
    const record = wiring.sessionStore.storedRecord(sessionId);

    if (record === null)
    {
        throw new Error(`The session store holds no session ${sessionId}.`);
    }

    return record;
}

/** The writes to the users table the request sent. */
function writesToUsersTable(wiring: AuthTestWiring): readonly FakeOrmStatement[]
{
    return wiring.database.statements().filter((statement) => statement.text.startsWith('update "users"'));
}

/** Posts a change of password from `client`, from `PASSWORD` to `NEW_PASSWORD` unless a case says otherwise. */
async function changePassword(
    client: SignedInClient,
    body: Partial<ChangePasswordRequestBody> = {}
): Promise<Awaited<ReturnType<SignedInClient["send"]>>>
{
    return await client.send("POST", "/change-password", {
        json: { currentPassword: PASSWORD, password: NEW_PASSWORD, ...body },
    });
}

describe("context.auth.changePassword() — a guest, and a call inside a transaction", () =>
{
    test("a guest is answered 401 by the call itself, and no password is checked", async () =>
    {
        const wiring = await wiringWithAda();

        const refused = await changePassword(wiring.client());

        expect(refused.response.status).toBe(401);
        expect(wiring.hashes.verificationCount).toBe(0);
        expect(writesToUsersTable(wiring)).toEqual([]);
    });

    test("inside a database transaction, it is refused with AuthInTransactionError before any password is checked", async () =>
    {
        const wiring = await wiringWithAda();
        const refusals: unknown[] = [];

        async function changePasswordInsideTransaction(context: RouteContext): Promise<HttpResponse>
        {
            try
            {
                await wiring.database.manager.connection().transaction(async () =>
                {
                    await context.auth.changePassword({ currentPassword: PASSWORD, password: NEW_PASSWORD });
                });
            }
            catch (refusal)
            {
                refusals.push(refusal);
            }

            return context.response.noContent();
        }

        wiring.webRoute("POST", "/change-password-in-transaction", changePasswordInsideTransaction);

        const { client } = await signedInAda(wiring);

        wiring.hashes.resetCounts();
        await client.send("POST", "/change-password-in-transaction");

        const [refusal] = refusals;

        expect(refusal).toBeInstanceOf(AuthInTransactionError);
        expect((refusal as AuthInTransactionError).refusal).toBe(AuthTransactionRefusal.InsideTransaction);
        expect(wiring.hashes.verificationCount).toBe(0);
        expect(wiring.sessionStore.callsOf("acquireLock")).toBe(0);
    });
});

describe("context.auth.changePassword() — a current password that is not the user's", () =>
{
    test("is answered 422 on the currentPassword field after exactly one hash verification", async () =>
    {
        const wiring = await wiringWithAda();
        const { client } = await signedInAda(wiring);

        wiring.hashes.resetCounts();

        const refused = await changePassword(client, { currentPassword: "not the password" });

        expect(refused.response.status).toBe(422);
        expect((await refused.response.json() as { errors: unknown }).errors).toEqual({ currentPassword: [IncorrectPasswordException.MESSAGE] });
        expect(wiring.hashes.verificationCount).toBe(1);
    });

    test("changes nothing: no hash is written, no link deleted, no session ended and no event dispatched", async () =>
    {
        const wiring = await wiringWithAda();
        const laptop = await signedInAda(wiring);
        const phone = await signedInAda(wiring);

        await changePassword(laptop.client, { currentPassword: "not the password" });

        expect(writesToUsersTable(wiring)).toEqual([]);
        expect(wiring.database.writeStatements()).toEqual([]);
        expect(wiring.events.eventsOf(PasswordChangedEvent)).toEqual([]);
        expect((await phone.client.send("GET", "/me")).response.status).toBe(200);
    });

    test.each([
        ["a number", 12_345_678],
        ["null", null],
        ["an object", { password: PASSWORD }],
        ["the password with a lone surrogate added", `${PASSWORD}\uD800`],
    ] as const)("a current password that cannot be one (%s) is checked as any wrong one: one hash verification and a 422", async (_label, currentPassword) =>
    {
        const wiring = await wiringWithAda();
        const { client } = await signedInAda(wiring);

        wiring.hashes.resetCounts();

        const refused = await changePassword(client, { currentPassword: currentPassword });

        expect(refused.response.status).toBe(422);
        expect(wiring.hashes.verificationCount).toBe(1);
        expect(writesToUsersTable(wiring)).toEqual([]);
    });
});

describe("context.auth.changePassword() — the write is guarded by the hash that was verified", () =>
{
    test("the UPDATE matches the user's row only while it still holds the hash the current password was checked against", async () =>
    {
        const wiring = await AuthTestWiring.create();
        const storedHash = await holdAda(wiring);
        const { client } = await signedInAda(wiring);

        AuthStatementAnswers.passwordWritten(wiring.database, REPLACED_STAMP);
        await changePassword(client);

        const [passwordWrite] = writesToUsersTable(wiring);

        expect(passwordWrite?.text).toContain('where "users"."id" = $3 and "users"."password_hash" = $4');
        expect(passwordWrite?.parameters[3]).toBe(storedHash);
    });

    test("an UPDATE that finds the hash changed since, by another request, writes nothing more and is answered as a wrong current password", async () =>
    {
        const wiring = await wiringWithAda();
        const laptop = await signedInAda(wiring);
        const phone = await signedInAda(wiring);

        // Postgres finds no row once another request wrote a new hash
        // between this request's check and its write.
        wiring.database.answerNoRowsToNextStatementContaining('update "users" set "password_hash"');

        const refused = await changePassword(laptop.client);

        expect(refused.response.status).toBe(422);
        expect((await refused.response.json() as { errors: unknown }).errors).toEqual({ currentPassword: [IncorrectPasswordException.MESSAGE] });
        expect(wiring.database.writeStatements().filter((statementText) => statementText.startsWith("delete from"))).toEqual([]);
        expect(wiring.events.eventsOf(PasswordChangedEvent)).toEqual([]);
        expect((await phone.client.send("GET", "/me")).response.status).toBe(200);
    });
});

describe("context.auth.changePassword() — a change that ends the other sessions", () =>
{
    test("is answered 204, and this session goes on under a new id: its row's id hash is replaced and its next request is still the user's", async () =>
    {
        const wiring = await wiringWithAda();
        const laptop = await signedInAda(wiring);
        const idHashBefore = storedSession(wiring, laptop.sessionId).tokenHash;

        AuthStatementAnswers.passwordWritten(wiring.database, REPLACED_STAMP);

        const changed = await changePassword(laptop.client);

        expect(changed.response.status).toBe(204);
        expect(changed.sessionSetCookie).not.toBeNull();
        expect(storedSession(wiring, laptop.sessionId).tokenHash).not.toBe(idHashBefore);

        AuthStatementAnswers.nextUserReadWithStamp(wiring.database, REPLACED_STAMP);

        expect((await laptop.client.send("GET", "/me")).response.status).toBe(200);
    });

    test("writes the new hash and a new sessions-invalidated stamp in one UPDATE, and this session holds the stamp the write answered", async () =>
    {
        const wiring = await wiringWithAda();
        const laptop = await signedInAda(wiring);

        AuthStatementAnswers.passwordWritten(wiring.database, REPLACED_STAMP);
        await changePassword(laptop.client);

        const [passwordWrite] = writesToUsersTable(wiring);

        expect(passwordWrite?.text).toStartWith('update "users" set "password_hash" = $1, "sessions_invalidated_stamp" = gen_random_uuid()::text,');
        expect(storedSession(wiring, laptop.sessionId).values[SessionFrameworkKeys.AUTH_SESSIONS_INVALIDATED_STAMP]).toBe(REPLACED_STAMP);
    });

    test("deletes the row of the user's other session, so its next request is a guest's", async () =>
    {
        const wiring = await wiringWithAda();
        const laptop = await signedInAda(wiring);
        const phone = await signedInAda(wiring);

        AuthStatementAnswers.passwordWritten(wiring.database, REPLACED_STAMP);
        await changePassword(laptop.client);

        expect(wiring.sessionStore.storedRecord(phone.sessionId)).toBeNull();
        expect(wiring.sessionStore.storedRecord(laptop.sessionId)).not.toBeNull();
        expect((await phone.client.send("GET", "/me")).response.status).toBe(401);
    });

    test("the other session stops working under the new stamp even when deleting its row failed", async () =>
    {
        const wiring = await wiringWithAda();
        const laptop = await signedInAda(wiring);
        const phone = await signedInAda(wiring);

        wiring.sessionStore.failNext("deleteForUser", new Error("The session store was made unreachable on purpose."));
        AuthStatementAnswers.passwordWritten(wiring.database, REPLACED_STAMP);
        await changePassword(laptop.client);

        expect(wiring.sessionStore.storedRecord(phone.sessionId)).not.toBeNull();

        AuthStatementAnswers.nextUserReadWithStamp(wiring.database, REPLACED_STAMP);

        expect((await phone.client.send("GET", "/me")).response.status).toBe(401);
    });

    test("dispatches PasswordChangedEvent with the reason `change` and the other sessions ended", async () =>
    {
        const wiring = await wiringWithAda();
        const { client } = await signedInAda(wiring);

        AuthStatementAnswers.passwordWritten(wiring.database, REPLACED_STAMP);
        await changePassword(client);

        const passwordChanged = wiring.events.onlyEventOf(PasswordChangedEvent);

        expect([passwordChanged.userId, passwordChanged.reason, passwordChanged.endedSessions]).toEqual([1, PasswordChangeReason.Change, true]);
    });

    test("deletes the user's reset links and magic links in the transaction that writes the hash", async () =>
    {
        const wiring = await wiringWithAda();
        const { client } = await signedInAda(wiring);
        const startIndex = wiring.database.statements().length;

        AuthStatementAnswers.passwordWritten(wiring.database, REPLACED_STAMP);
        await changePassword(client);

        const changeStatements = wiring.database.statements().slice(startIndex).map((statement) => statement.text);
        const hashWriteIndex = changeStatements.findIndex((statementText) => statementText.startsWith('update "users" set "password_hash"'));

        expect(changeStatements.slice(hashWriteIndex - 1, hashWriteIndex + 4)).toEqual([
            "begin",
            changeStatements[hashWriteIndex],
            'delete from "reset_tokens" where "reset_tokens"."user_id" = $1',
            'delete from "magic_login_links" where "magic_login_links"."user_id" = $1',
            "commit",
        ]);
    });
});

describe("context.auth.changePassword() — told to keep the other sessions", () =>
{
    test("{ invalidateOtherSessions: false } leaves the stamp as it was, and the other session goes on", async () =>
    {
        const wiring = await wiringWithAda();
        const laptop = await signedInAda(wiring);
        const phone = await signedInAda(wiring);

        AuthStatementAnswers.passwordWritten(wiring.database, TestUsersTable.STORED_STAMP);

        const changed = await changePassword(laptop.client, { options: { invalidateOtherSessions: false } });
        const [passwordWrite] = writesToUsersTable(wiring);

        expect(changed.response.status).toBe(204);
        expect(passwordWrite?.text).not.toContain('"sessions_invalidated_stamp" = ');
        expect(wiring.sessionStore.callsOf("deleteForUser")).toBe(0);
        expect((await phone.client.send("GET", "/me")).response.status).toBe(200);
        expect((await laptop.client.send("GET", "/me")).response.status).toBe(200);
    });

    test("PasswordChangedEvent then says no session was ended", async () =>
    {
        const wiring = await wiringWithAda();
        const { client } = await signedInAda(wiring);

        AuthStatementAnswers.passwordWritten(wiring.database, TestUsersTable.STORED_STAMP);
        await changePassword(client, { options: { invalidateOtherSessions: false } });

        expect(wiring.events.onlyEventOf(PasswordChangedEvent).endedSessions).toBe(false);
    });

    test.each([
        ["text", "no"],
        ["a number", 0],
        ["null", null],
        ["an object", {}],
    ] as const)("an invalidateOtherSessions option that is not true or false (%s) is refused before the lock is taken or any password checked", async (_label, optionValue) =>
    {
        const wiring = await wiringWithAda();
        const refusals: unknown[] = [];

        async function changePasswordWithOption(context: RouteContext): Promise<HttpResponse>
        {
            try
            {
                await context.auth.changePassword(
                    { currentPassword: PASSWORD, password: NEW_PASSWORD },
                    { invalidateOtherSessions: optionValue } as unknown as ChangePasswordOptions
                );
            }
            catch (refusal)
            {
                refusals.push(refusal);
            }

            return context.response.noContent();
        }

        wiring.webRoute("POST", "/change-password-with-option", changePasswordWithOption);

        const { client } = await signedInAda(wiring);

        wiring.hashes.resetCounts();
        await client.send("POST", "/change-password-with-option");

        expect(refusals[0]).toBeInstanceOf(InvalidAuthOptionError);
        expect((refusals[0] as InvalidAuthOptionError).optionName).toBe("invalidateOtherSessions");
        expect(wiring.sessionStore.callsOf("acquireLock")).toBe(0);
        expect(wiring.hashes.verificationCount).toBe(0);
    });

    test.each([
        ["the empty string", ""],
        ["a lone surrogate", "pass\uD800word"],
        ["a number", 12_345_678],
        ["null", null],
    ] as const)("a new password that cannot be one (%s) is refused with UnusablePasswordError before the current password is checked", async (_label, password) =>
    {
        const wiring = await wiringWithAda();
        const refusals: unknown[] = [];

        async function changeToPostedPassword(context: RouteContext): Promise<HttpResponse>
        {
            try
            {
                await context.auth.changePassword({ currentPassword: PASSWORD, password: password } as unknown as ChangePasswordInput);
            }
            catch (refusal)
            {
                refusals.push(refusal);
            }

            return context.response.noContent();
        }

        wiring.webRoute("POST", "/change-to-posted-password", changeToPostedPassword);

        const { client } = await signedInAda(wiring);

        wiring.hashes.resetCounts();
        await client.send("POST", "/change-to-posted-password");

        expect(refusals[0]).toBeInstanceOf(UnusablePasswordError);
        expect((refusals[0] as UnusablePasswordError).message).not.toContain("pass\uD800word");
        expect(wiring.hashes.verificationCount).toBe(0);
        expect(writesToUsersTable(wiring)).toEqual([]);
    });
});

describe("context.auth.changePassword() — the session's lock", () =>
{
    test("is taken before the new hash is written, and held until the session is saved", async () =>
    {
        const wiring = await wiringWithAda();
        const { client, sessionId } = await signedInAda(wiring);
        const lockAtWrite: { acquireLockCalls: number; lockOwner: string | null }[] = [];

        wiring.database.whileAnsweringNextStatementContaining('update "users" set "password_hash"', () =>
        {
            lockAtWrite.push({
                acquireLockCalls: wiring.sessionStore.callsOf("acquireLock"),
                lockOwner: wiring.sessionStore.storedLease(sessionId)?.lockOwner ?? null,
            });
        });
        AuthStatementAnswers.passwordWritten(wiring.database, REPLACED_STAMP);
        await changePassword(client);

        expect(lockAtWrite).toHaveLength(1);
        expect(lockAtWrite[0]?.acquireLockCalls).toBe(1);
        expect(lockAtWrite[0]?.lockOwner).not.toBeNull();
        expect(wiring.sessionStore.storedLease(sessionId)?.lockOwner).toBeNull();
    });

    test("a wait for it that outlasts session.lock.wait is answered 503, and no password is checked or written", async () =>
    {
        const wiring = await wiringWithAda({ sessions: { session: { lock: { wait: Duration.ofMilliseconds(0) } } } });
        const holderReached = Promise.withResolvers<void>();
        const holderReleased = Promise.withResolvers<void>();

        async function holdTheLock(context: RouteContext): Promise<HttpResponse>
        {
            holderReached.resolve();
            await holderReleased.promise;

            return context.response.noContent();
        }

        wiring.webRoute("POST", "/hold-the-lock", holdTheLock).middleware(SessionLockMiddleware);

        const { client } = await signedInAda(wiring);
        const holding = client.send("POST", "/hold-the-lock");

        await holderReached.promise;
        wiring.hashes.resetCounts();

        const waited = await changePassword(client);

        holderReleased.resolve();
        await holding;

        expect(waited.response.status).toBe(503);
        expect(wiring.hashes.verificationCount).toBe(0);
        expect(writesToUsersTable(wiring)).toEqual([]);
    });

    test("a session not stored yet takes no lock: it has no row, so no other request can hold one", async () =>
    {
        const wiring = await wiringWithAda();

        async function signInAndChangePassword(context: RouteContext): Promise<HttpResponse>
        {
            await context.auth.authenticate({ email: ADA, password: PASSWORD });
            await context.auth.changePassword({ currentPassword: PASSWORD, password: NEW_PASSWORD });

            return context.response.noContent();
        }

        // A GET carries no CSRF check, so a first request with no cookie,
        // and so no stored session, reaches the call.
        wiring.webRoute("GET", "/sign-in-and-change-password", signInAndChangePassword);
        AuthStatementAnswers.passwordWritten(wiring.database, REPLACED_STAMP);

        const answered = await wiring.client().send("GET", "/sign-in-and-change-password");

        expect(answered.response.status).toBe(204);
        expect(wiring.sessionStore.callsOf("acquireLock")).toBe(0);
    });
});
