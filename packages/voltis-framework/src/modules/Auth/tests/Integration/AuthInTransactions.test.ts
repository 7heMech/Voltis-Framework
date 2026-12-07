import { afterEach, describe, expect, test } from "bun:test";
import { EmailVerification } from "@voltis/modules/Auth/EmailVerification";
import { AuthMailKind } from "@voltis/modules/Auth/Enums/AuthMailKind";
import { AuthTransactionRefusal } from "@voltis/modules/Auth/Enums/AuthTransactionRefusal";
import { AuthInTransactionError } from "@voltis/modules/Auth/Errors/AuthInTransactionError";
import { EmailVerifiedEvent } from "@voltis/modules/Auth/Events/EmailVerifiedEvent";
import { UserCreatedEvent } from "@voltis/modules/Auth/Events/UserCreatedEvent";
import { SendAuthMailJob } from "@voltis/modules/Auth/FrameworkJobs/SendAuthMailJob";
import { MagicLinks } from "@voltis/modules/Auth/MagicLinks";
import { Passwords } from "@voltis/modules/Auth/Passwords";
import type { AuthUserId } from "@voltis/modules/Auth/Types/AuthUserId";
import { RequestScopeEndedError } from "@voltis/modules/Container/RequestScope/Errors/RequestScopeEndedError";
import type { DatabaseConnectionConfig } from "@voltis/modules/Database/Config/DatabaseConfig";
import type { DatabaseConnection } from "@voltis/modules/Database/DatabaseConnection";
import { AfterCommitHookError } from "@voltis/modules/Database/Errors/AfterCommitHookError";
import { AfterCommitHookFailureMode } from "@voltis/modules/Database/Types/AfterCommitHookFailureMode";
import type { HttpResponse } from "@voltis/modules/Http/HttpResponse";
import type { RouteContext } from "@voltis/modules/Http/Routing/Types/RouteHandler";
import { LogLevel } from "@voltis/modules/Logging/LogLevel";
import { FailureCapture } from "@voltis/modules/Testing/Internal/Assertions/FailureCapture";
import { LeftRunningWork } from "@voltis/modules/Testing/Internal/Async/LeftRunningWork";
import { AuthMailReading } from "@voltis/modules/Testing/Internal/Auth/AuthMailReading";
import { AuthModuleBoot, AuthModuleQueue } from "@voltis/modules/Testing/Internal/Auth/AuthModuleBoot";
import { AuthStatementAnswers } from "@voltis/modules/Testing/Internal/Auth/AuthStatementAnswers";
import { AuthTestWiring } from "@voltis/modules/Testing/Internal/Auth/AuthTestWiring";
import type { AuthTestWiringOptions } from "@voltis/modules/Testing/Internal/Auth/AuthTestWiring";
import { TestUsersTable } from "@voltis/modules/Testing/Internal/Auth/TestUsersTable";
import { FakeDatabase } from "@voltis/modules/Testing/Internal/Database/FakeDatabase";
import { flushTestLogger } from "@voltis/modules/Testing/Internal/Logging/LoggingTestHelpers";
import { runInTestRequestScope } from "@voltis/modules/Testing/Internal/RequestScope/RequestScopeTestHelpers";

/**
 * The Auth module against the database transactions around a call, row
 * by row of its contract. A session is saved when the response is sent
 * and an email cannot be taken back, so a call that changes the session,
 * or sends an email inside itself, is refused inside any transaction,
 * and the refusal is decided before anything is read: it never says
 * whether an address has an account. `Auth.createUser()` and
 * `Auth.deleteUser()` join the one read-write transaction on the users
 * table's connection, and hold their event and the sessions they revoke
 * for its COMMIT, and a failure in that held work follows the
 * transaction's `afterCommitHookFailure` setting. A call that writes in a
 * transaction of its own, such as `Passwords.set()` or
 * `EmailVerification.verify()`, dispatches its event only once that
 * COMMIT stands, and the reads run inside any transaction, reading
 * through it when it is on the users table's connection. With auth mail
 * queued, the email is left to the queue, whose `sync` connection makes
 * and sends it at the COMMIT of the transaction around the call.
 *
 * Each shape of transaction is opened through the Database module's own
 * calls. Another connection is the `secondary` connection of a second
 * fake database, or of the wiring's own where a case reads the moment
 * that connection's COMMIT is answered: what the Auth module sees of it
 * is a transaction open on a connection that is not the users table's,
 * which is all a second connection is to the placement it asks. The
 * fake keeps what an INSERT sent even when its transaction rolls back,
 * so what a rollback undoes is shown in the live tier; these cases pin
 * where each statement went and what the module did around it.
 */

const PASSWORD = "correct horse battery staple";

const NEW_PASSWORD = "a brand new passphrase";

/** Every shape of transaction a call can be made in, as the contract names them. */
const TransactionShape = {
    Open: "an open transaction",
    ReadOnly: "a read-only transaction",
    OtherConnection: "a transaction on another connection",
    TwoOpen: "two open transactions",
    StreamOpen: "a transaction with a stream open",
    HandleOpen: "a beginTransaction() handle open in the request",
    LeftRunning: "work a settled transaction left running",
} as const;

type TransactionShape = typeof TransactionShape[keyof typeof TransactionShape];

/** The shapes, each with the refusal a call that may run inside no transaction gets in it. */
const SHAPES_REFUSING_EVERY_CALL: readonly (readonly [TransactionShape, AuthTransactionRefusal])[] = [
    [TransactionShape.Open, AuthTransactionRefusal.InsideTransaction],
    [TransactionShape.ReadOnly, AuthTransactionRefusal.InsideTransaction],
    [TransactionShape.OtherConnection, AuthTransactionRefusal.InsideTransaction],
    [TransactionShape.HandleOpen, AuthTransactionRefusal.ManualHandleOpen],
    [TransactionShape.LeftRunning, AuthTransactionRefusal.LeftRunningBySettledTransaction],
];

/** The shapes a users-table write cannot join, each with the refusal it gets. */
const SHAPES_A_USERS_WRITE_CANNOT_JOIN: readonly (readonly [TransactionShape, AuthTransactionRefusal])[] = [
    [TransactionShape.ReadOnly, AuthTransactionRefusal.TransactionCannotTakeWrite],
    [TransactionShape.OtherConnection, AuthTransactionRefusal.TransactionCannotTakeWrite],
    [TransactionShape.TwoOpen, AuthTransactionRefusal.TransactionCannotTakeWrite],
    [TransactionShape.StreamOpen, AuthTransactionRefusal.TransactionCannotTakeWrite],
    [TransactionShape.HandleOpen, AuthTransactionRefusal.ManualHandleOpen],
    [TransactionShape.LeftRunning, AuthTransactionRefusal.LeftRunningBySettledTransaction],
];

/** The phrase only each refusal's message has. */
const REFUSAL_WORDING: Readonly<Record<AuthTransactionRefusal, string>> = {
    [AuthTransactionRefusal.InsideTransaction]: "was called inside a database transaction, which it cannot be.",
    [AuthTransactionRefusal.TransactionCannotTakeWrite]: "was called inside a database transaction its write cannot join",
    [AuthTransactionRefusal.ManualHandleOpen]: "was called while a beginTransaction() handle is open in this request.",
    [AuthTransactionRefusal.LeftRunningBySettledTransaction]: "was called by work a database transaction started and did not await",
    [AuthTransactionRefusal.DirectMailInsideTransaction]: "inside a database transaction while auth.mail.queued is false",
};

/** The auth config with each auth email queued as a job. */
const QUEUED_AUTH_CONFIG = { ...AuthModuleBoot.DEFAULT_AUTH_CONFIG, mail: { queued: true } };

/** The connection that stands in for one that is not the users table's. */
const SECONDARY_CONNECTION: DatabaseConnectionConfig = {
    driver: "postgres",
    host: "secondary.internal",
    database: "secondary_db",
    username: "app_user",
};

/** How far a reset link asked for has got: the rows made for links, the mails sent and the events heard. */
type ResetLinkProgress = {
    readonly linksMade: number;
    readonly mailsSent: number;
    readonly eventsHeard: readonly string[];
};

/** A reset link that has got nowhere: no link made, no mail sent, no event heard. */
const NOTHING_DONE_YET: ResetLinkProgress = { linksMade: 0, mailsSent: 0, eventsHeard: [] };

/** The tables the Auth module reads and writes, by the quoted names its statements use. */
const AUTH_TABLE_NAMES: readonly string[] = ["\"users\"", "\"reset_tokens\"", "\"magic_login_links\"", "\"email_verification_codes\""];

/** The fake databases that stand in for another connection, released after each case. */
const otherConnectionDatabases: FakeDatabase[] = [];

// Registered before the wiring's isolation, so these are released while
// the logger their shutdown writes to is still bound.
afterEach(async () =>
{
    for (const otherDatabase of otherConnectionDatabases.splice(0))
    {
        await otherDatabase.release();
    }
});

AuthTestWiring.installIsolation();

/** A connection named `secondary`, on a fake of its own, that is not the users table's. */
function secondaryConnection(): DatabaseConnection
{
    const otherDatabase = FakeDatabase.create({
        extraConnections: { secondary: SECONDARY_CONNECTION },
    });

    otherConnectionDatabases.push(otherDatabase);

    return otherDatabase.manager.connection("secondary");
}

/**
 * Runs `work` inside `shape`, on the users table's connection unless the
 * shape names another, and answers what `work` answered. A handle is
 * seen only inside a request scope, so the calling code runs in one for
 * that shape.
 */
async function runInsideShape<ResultType>(wiring: AuthTestWiring, shape: TransactionShape, work: () => Promise<ResultType>): Promise<ResultType>
{
    const usersConnection = wiring.database.manager.connection();

    switch (shape)
    {
        case TransactionShape.Open:
            return await usersConnection.transaction(async () => await work());
        case TransactionShape.ReadOnly:
            return await usersConnection.transaction(async () => await work(), { readOnly: true });
        case TransactionShape.OtherConnection:
            return await secondaryConnection().transaction(async () => await work());
        case TransactionShape.TwoOpen:
        {
            const otherConnection = secondaryConnection();

            return await usersConnection.transaction(async () => await otherConnection.transaction(async () => await work()));
        }
        case TransactionShape.StreamOpen:
            return await usersConnection.transaction(async () =>
            {
                const openStream = usersConnection.from(TestUsersTable.bigint).select(TestUsersTable.bigint.id).stream({ batchSize: 1 });

                // A stream that has read every row closes itself and holds
                // no slot, so the shape needs a users row left to read.
                if ((await openStream.next()).done === true)
                {
                    throw new Error("The stream found no users row, so it closed at once: hold a row before opening this shape.");
                }

                try
                {
                    return await work();
                }
                finally
                {
                    await openStream.close();
                }
            });
        case TransactionShape.HandleOpen:
        {
            const handle = await usersConnection.beginTransaction();

            try
            {
                return await work();
            }
            finally
            {
                await handle.rollback();
            }
        }
        case TransactionShape.LeftRunning:
        {
            const transactionSettled = Promise.withResolvers<void>();
            const leftRunning = await usersConnection.transaction(async () => LeftRunningWork.startAfter(transactionSettled.promise, work));

            transactionSettled.resolve();

            return await leftRunning.settled;
        }
    }
}

/** The `AuthInTransactionError` `work` is refused with inside `shape`. Fails naming what happened instead. */
async function refusalInside(wiring: AuthTestWiring, shape: TransactionShape, work: () => Promise<unknown>): Promise<AuthInTransactionError>
{
    return await FailureCapture.rejection(async () => await runInsideShape(wiring, shape, work), AuthInTransactionError);
}

/** The same, for a call made outside a route: run in a request scope of its own, so a handle can be seen. */
async function refusalInsideRequest(wiring: AuthTestWiring, shape: TransactionShape, work: () => Promise<unknown>): Promise<AuthInTransactionError>
{
    return await runInTestRequestScope(async () => await refusalInside(wiring, shape, work));
}

/** That `refusal` is the one `refusal` names, for `call`, worded for it. */
function expectRefusal(refusal: AuthInTransactionError, call: string, expectedRefusal: AuthTransactionRefusal): void
{
    expect(refusal.call).toBe(call);
    expect(refusal.refusal).toBe(expectedRefusal);
    expect(refusal.message).toStartWith(call);
    expect(refusal.message).toContain(REFUSAL_WORDING[expectedRefusal]);
}

/** How many statements sent so far name one of the Auth module's tables. */
function authTableStatementCount(wiring: AuthTestWiring): number
{
    return wiring.database.statements().filter(
        (statement) => AUTH_TABLE_NAMES.some((tableName) => statement.text.includes(tableName))
    ).length;
}

/** How far a reset link asked for has got, read from the fake database, the mail driver and the events heard. */
function resetLinkProgressOf(wiring: AuthTestWiring): ResetLinkProgress
{
    return {
        linksMade: wiring.database.insertedRowsSoFar().filter((insertedRow) => insertedRow.tableName === "reset_tokens").length,
        mailsSent: wiring.mailDriver.sentMails.length,
        eventsHeard: [...wiring.events.namesHeard()],
    };
}

/**
 * A wiring whose fake holds Ada (id 1) and an admin (id 2), each with
 * `PASSWORD`, whose rule lets anyone sign in as another user, with a
 * sign-in route, a route that signs the admin in as Ada, and a route that
 * answers who the request is.
 */
async function wiringWithAccounts(options: AuthTestWiringOptions = {}): Promise<AuthTestWiring>
{
    const wiring = await AuthTestWiring.create({ allowImpersonationWhen: () => true, ...options });
    const passwordHash = await wiring.hashes.make(PASSWORD);

    wiring.database.hold(TestUsersTable.TABLE_NAME, [
        TestUsersTable.heldRow({ id: 1, email: "ada@example.test", passwordHash: passwordHash }),
        TestUsersTable.heldRow({ id: 2, email: "admin@example.test", passwordHash: passwordHash, firstName: "Admin" }),
    ]);
    wiring.signInRoute();
    wiring.webRoute("POST", "/impersonate-ada", impersonateAda);
    wiring.webRoute("GET", "/whoami", whoAmI);
    wiring.hashes.resetCounts();

    return wiring;
}

async function impersonateAda(context: RouteContext): Promise<HttpResponse>
{
    await context.auth.impersonate(TestUsersTable.appBuiltUser({ id: 1 }), { readOnly: false });

    return context.response.noContent();
}

function whoAmI(context: RouteContext): HttpResponse
{
    const impersonator = context.auth.impersonator;

    return context.response.json({
        id: context.auth.id,
        impersonatorId: impersonator === null ? null : TestUsersTable.rowOf(impersonator).id,
    });
}

/** Who the request is, as the next request of the client's session sees it. */
type WhoAmI = { readonly id: number | null; readonly impersonatorId: number | null };

/** Who is signed in before a session call is made, as each call needs. */
const SignedInBeforeCall = {
    Guest: "a guest",
    Ada: "Ada",
    Admin: "the admin",
    AdminAsAda: "the admin, signed in as Ada",
} as const;

type SignedInBeforeCall = typeof SignedInBeforeCall[keyof typeof SignedInBeforeCall];

/** One `context.auth` call that changes the request's session. */
type SessionCall = {
    /** The call, as a case names it. */
    readonly label: string;

    /** The call, as its refusal names it. */
    readonly call: string;

    readonly signedIn: SignedInBeforeCall;
    readonly run: (context: RouteContext) => Promise<unknown>;
};

/** Every `context.auth` call that changes the request's session, as the contract lists them. */
const SESSION_CALLS: readonly SessionCall[] = [
    {
        label: "context.auth.authenticate()",
        call: "context.auth.authenticate()",
        signedIn: SignedInBeforeCall.Guest,
        run: async (context) => await context.auth.authenticate({ email: "ada@example.test", password: PASSWORD }),
    },
    {
        // tryAuthenticate() is refused under the name of the sign-in it is a form of.
        label: "context.auth.tryAuthenticate()",
        call: "context.auth.authenticate()",
        signedIn: SignedInBeforeCall.Guest,
        run: async (context) => await context.auth.tryAuthenticate({ email: "ada@example.test", password: PASSWORD }),
    },
    {
        label: "context.auth.establishSession()",
        call: "context.auth.establishSession()",
        signedIn: SignedInBeforeCall.Guest,
        run: async (context) => await context.auth.establishSession(TestUsersTable.appBuiltUser({ id: 1 })),
    },
    {
        label: "context.auth.authenticateWithMagicLink()",
        call: "context.auth.authenticateWithMagicLink()",
        signedIn: SignedInBeforeCall.Guest,
        run: async (context) => await context.auth.authenticateWithMagicLink("A".repeat(43)),
    },
    {
        label: "context.auth.invalidateSession()",
        call: "context.auth.invalidateSession()",
        signedIn: SignedInBeforeCall.Ada,
        run: async (context) => await context.auth.invalidateSession(),
    },
    {
        label: "context.auth.changePassword()",
        call: "context.auth.changePassword()",
        signedIn: SignedInBeforeCall.Ada,
        run: async (context) => await context.auth.changePassword({ currentPassword: PASSWORD, password: NEW_PASSWORD }),
    },
    {
        label: "context.auth.requestEmailChange()",
        call: "context.auth.requestEmailChange()",
        signedIn: SignedInBeforeCall.Ada,
        run: async (context) => await context.auth.requestEmailChange({ email: "ada.new@example.test", currentPassword: PASSWORD }),
    },
    {
        label: "context.auth.confirmEmailChange()",
        call: "context.auth.confirmEmailChange()",
        signedIn: SignedInBeforeCall.Ada,
        run: async (context) => await context.auth.confirmEmailChange("ABCD-EFGH"),
    },
    {
        label: "context.auth.resendEmailChangeCode()",
        call: "context.auth.resendEmailChangeCode()",
        signedIn: SignedInBeforeCall.Ada,
        run: async (context) => await context.auth.resendEmailChangeCode(),
    },
    {
        label: "context.auth.cancelEmailChange()",
        call: "context.auth.cancelEmailChange()",
        signedIn: SignedInBeforeCall.Ada,
        run: async (context) => await context.auth.cancelEmailChange(),
    },
    {
        label: "context.auth.impersonate()",
        call: "context.auth.impersonate()",
        signedIn: SignedInBeforeCall.Admin,
        run: async (context) => await context.auth.impersonate(TestUsersTable.appBuiltUser({ id: 1 }), { readOnly: false }),
    },
    {
        label: "context.auth.stopImpersonating()",
        call: "context.auth.stopImpersonating()",
        signedIn: SignedInBeforeCall.AdminAsAda,
        run: async (context) => await context.auth.stopImpersonating(),
    },
];

/** Who the request is once each starting point is reached, and so stays after a refused call. */
const WHO_IS_SIGNED_IN: Readonly<Record<SignedInBeforeCall, WhoAmI>> = {
    [SignedInBeforeCall.Guest]: { id: null, impersonatorId: null },
    [SignedInBeforeCall.Ada]: { id: 1, impersonatorId: null },
    [SignedInBeforeCall.Admin]: { id: 2, impersonatorId: null },
    [SignedInBeforeCall.AdminAsAda]: { id: 1, impersonatorId: 2 },
};

/** Every session call in every shape that refuses it, as rows of a case table. */
const SESSION_CALLS_IN_EVERY_SHAPE = SESSION_CALLS.flatMap((sessionCall) => SHAPES_REFUSING_EVERY_CALL.map(
    ([shape, expectedRefusal]) => [sessionCall.label, shape, expectedRefusal, sessionCall] as const
));

/** Every session call that needs someone signed in, as rows of a case table. */
const SESSION_CALLS_NEEDING_A_SIGNED_IN_USER = SESSION_CALLS
    .filter((sessionCall) => sessionCall.signedIn !== SignedInBeforeCall.Guest)
    .map((sessionCall) => [sessionCall.label, sessionCall] as const);

/** The calls outside a request that write in a transaction of their own, each as its refusal names it. */
const MANAGER_CALLS: readonly (readonly [string, (wiring: AuthTestWiring) => Promise<unknown>])[] = [
    ["Passwords.reset()", async () => await Passwords.reset({ token: "A".repeat(43), password: NEW_PASSWORD })],
    ["Passwords.set()", async () => await Passwords.set(1 as AuthUserId, NEW_PASSWORD)],
    ["EmailVerification.verify()", async () => await EmailVerification.verify(TestUsersTable.appBuiltUser({ id: 1 }), "ABCD-EFGH")],
    ["Auth.changeEmail()", async (wiring) => await wiring.auth.changeEmail(1 as AuthUserId, "ada.new@example.test")],
];

describe("a call that changes the request's session, with no transaction around it", () =>
{
    test("runs: authenticate() signs the visitor in, and invalidateSession() signs them out", async () =>
    {
        const wiring = await wiringWithAccounts();
        const client = wiring.client();

        wiring.webRoute("POST", "/sign-out", async (context: RouteContext): Promise<HttpResponse> =>
        {
            await context.auth.invalidateSession();

            return context.response.noContent();
        });

        await client.signIn(AuthTestWiring.SIGN_IN_PATH, "ada@example.test", PASSWORD);

        const signedIn = await (await client.send("GET", "/whoami")).response.json() as WhoAmI;

        client.forgetCsrfToken();
        await client.send("POST", "/sign-out");

        const signedOut = await (await client.send("GET", "/whoami")).response.json() as WhoAmI;

        expect([signedIn.id, signedOut.id]).toEqual([1, null]);
        expect(wiring.events.namesHeard()).toContain("UserSignedInEvent");
        expect(wiring.events.namesHeard()).toContain("UserSignedOutEvent");
    });
});

describe("a call that changes the request's session, inside a transaction, beside a handle, or from work a settled transaction left running", () =>
{
    // The refusal comes before anything is read: no password is checked,
    // no statement names a table of the Auth module's, and who the
    // session belongs to is what it was.
    test.each(SESSION_CALLS_IN_EVERY_SHAPE)("%s inside %s is refused with AuthInTransactionError (%s) before anything is read, and the session's user is unchanged", async (_label, shape, expectedRefusal, sessionCall) =>
    {
        const wiring = await wiringWithAccounts();
        const client = wiring.client();
        const callOutcomes: { refusal: AuthInTransactionError; authStatementsDuringCall: number }[] = [];

        wiring.webRoute("POST", "/call-in-shape", async (context: RouteContext): Promise<HttpResponse> =>
        {
            const authStatementsBefore = authTableStatementCount(wiring);
            const refusal = await refusalInside(wiring, shape, async () => await sessionCall.run(context));

            callOutcomes.push({ refusal: refusal, authStatementsDuringCall: authTableStatementCount(wiring) - authStatementsBefore });

            return context.response.noContent();
        });

        if (sessionCall.signedIn !== SignedInBeforeCall.Guest)
        {
            await client.signIn(AuthTestWiring.SIGN_IN_PATH, sessionCall.signedIn === SignedInBeforeCall.Ada ? "ada@example.test" : "admin@example.test", PASSWORD);
        }

        if (sessionCall.signedIn === SignedInBeforeCall.AdminAsAda)
        {
            await client.send("POST", "/impersonate-ada");
        }

        wiring.hashes.resetCounts();

        const answer = await client.send("POST", "/call-in-shape");
        const afterwards = await (await client.send("GET", "/whoami")).response.json() as WhoAmI;

        expect(answer.response.status).toBe(204);
        expect(callOutcomes).toHaveLength(1);
        expectRefusal(callOutcomes[0]!.refusal, sessionCall.call, expectedRefusal);
        expect(callOutcomes[0]!.authStatementsDuringCall).toBe(0);
        expect(wiring.hashes.verificationCount).toBe(0);
        expect(wiring.hashes.hashCount).toBe(0);
        expect(afterwards).toEqual(WHO_IS_SIGNED_IN[sessionCall.signedIn]);
    });

    // A call made inside a transaction is a mistake in the app's code,
    // whoever the visitor is, so it is refused for a guest too, and not
    // answered as a guest's call would be.
    test.each(SESSION_CALLS_NEEDING_A_SIGNED_IN_USER)("%s made by a guest inside a transaction is refused with AuthInTransactionError, the transaction checked before who is signed in", async (_label, sessionCall) =>
    {
        const wiring = await wiringWithAccounts();
        const refusals: AuthInTransactionError[] = [];

        wiring.webRoute("POST", "/guest-call-inside", async (context: RouteContext): Promise<HttpResponse> =>
        {
            refusals.push(await refusalInside(wiring, TransactionShape.Open, async () => await sessionCall.run(context)));

            return context.response.noContent();
        });

        const answer = await wiring.client().send("POST", "/guest-call-inside");

        expect(answer.response.status).toBe(204);
        expect(refusals).toHaveLength(1);
        expectRefusal(refusals[0]!, sessionCall.call, AuthTransactionRefusal.InsideTransaction);
    });

    test("the refusal tells the caller to make the call once the transaction has returned, and not from an afterCommit() callback queued inside it", async () =>
    {
        const wiring = await wiringWithAccounts();
        const refusals: AuthInTransactionError[] = [];

        wiring.webRoute("POST", "/sign-in-inside", async (context: RouteContext): Promise<HttpResponse> =>
        {
            refusals.push(await refusalInside(wiring, TransactionShape.Open, async () => await SESSION_CALLS[0]!.run(context)));

            return context.response.noContent();
        });

        await wiring.client().send("POST", "/sign-in-inside");

        expect(refusals[0]?.message).toContain(
            "Make the call once the transaction has returned, and not from an afterCommit() callback queued inside it."
        );
    });

    test("from work that outlived its request, a call that changes the session is refused with RequestScopeEndedError naming it, and the session is left as it was", async () =>
    {
        const wiring = await wiringWithAccounts();
        const requestAnswered = Promise.withResolvers<void>();
        const startedInRequest: LeftRunningWork<RequestScopeEndedError>[] = [];

        wiring.webRoute("POST", "/sign-in-then-leave-work", async (context: RouteContext): Promise<HttpResponse> =>
        {
            await context.auth.establishSession(TestUsersTable.appBuiltUser({ id: 1 }));
            startedInRequest.push(LeftRunningWork.startAfter(
                requestAnswered.promise,
                async () => await FailureCapture.rejection(async () => await context.auth.invalidateSession(), RequestScopeEndedError)
            ));

            return context.response.noContent();
        });

        const client = wiring.client();

        await client.send("POST", "/sign-in-then-leave-work");
        requestAnswered.resolve();

        const refusal = await startedInRequest[0]!.settled;

        expect(refusal.serviceLabel).toBe("context.auth.invalidateSession()");
        expect(((await (await client.send("GET", "/whoami")).response.json()) as WhoAmI).id).toBe(1);
    });
});

describe("Passwords.reset(), Passwords.set(), EmailVerification.verify() and Auth.changeEmail()", () =>
{
    test("with no transaction, Passwords.set() writes in a transaction of its own, and only once its COMMIT stands are the sessions revoked and the event dispatched", async () =>
    {
        const wiring = await wiringWithAccounts();
        const heardWhenCommitWasSent: (readonly string[])[] = [];

        await wiring.sessionWiring.withSession({ userId: 1 });
        AuthStatementAnswers.passwordWritten(wiring.database, "a-new-stamp");
        wiring.database.whileAnsweringNextStatementContaining("commit", () =>
        {
            heardWhenCommitWasSent.push([...wiring.events.namesHeard()]);
        });

        await Passwords.set(1 as AuthUserId, NEW_PASSWORD);

        expect(wiring.database.statementTexts()[0]).toBe("begin");
        expect(wiring.database.statementTexts().at(-1)).toBe("commit");
        expect(heardWhenCommitWasSent).toEqual([[]]);
        expect(wiring.events.namesHeard()).toEqual(["SessionsRevokedEvent", "PasswordChangedEvent"]);
        expect(wiring.storedSessionCountOf(1)).toBe(0);
    });

    test("with no transaction, EmailVerification.verify() marks the address verified in a transaction of its own, and dispatches EmailVerifiedEvent only once its COMMIT stands", async () =>
    {
        const wiring = await AuthTestWiring.create({
            heldUsers: [TestUsersTable.heldRow({ id: 1, email: "ada@example.test", emailVerifiedAt: null })],
        });
        const ada = TestUsersTable.appBuiltUser({ id: 1 });
        const verifiedEventsWhenCommitWasSent: number[] = [];

        await EmailVerification.send(ada);

        const mailedCode = AuthMailReading.lastSentTo(wiring.mailDriver.sentMails, "ada@example.test").code ?? "no code was mailed";
        const statementsBeforeVerify = wiring.database.statementTexts().length;

        wiring.database.whileAnsweringNextStatementContaining("commit", () =>
        {
            verifiedEventsWhenCommitWasSent.push(wiring.events.eventsOf(EmailVerifiedEvent).length);
        });

        await EmailVerification.verify(ada, mailedCode);

        const verifyStatements = wiring.database.statementTexts().slice(statementsBeforeVerify);

        expect(verifyStatements[0]).toBe("begin");
        expect(verifyStatements.some((statementText) => statementText.startsWith("update \"users\" set \"email_verified_at\""))).toBe(true);
        expect(verifyStatements.at(-1)).toBe("commit");
        expect(verifiedEventsWhenCommitWasSent).toEqual([0]);
        expect(wiring.events.onlyEventOf(EmailVerifiedEvent).userId).toBe(1);
    });

    test.each(MANAGER_CALLS.flatMap(([call, run]) => SHAPES_REFUSING_EVERY_CALL.map(
        ([shape, expectedRefusal]) => [call, shape, expectedRefusal, run] as const
    )))("%s inside %s is refused with AuthInTransactionError (%s) before any password is hashed or any row is read or changed", async (call, shape, expectedRefusal, run) =>
    {
        const wiring = await wiringWithAccounts();

        await wiring.sessionWiring.withSession({ userId: 1 });

        const refusal = await refusalInsideRequest(wiring, shape, async () => await run(wiring));

        expectRefusal(refusal, call, expectedRefusal);
        expect(authTableStatementCount(wiring)).toBe(0);
        expect(wiring.hashes.hashCount).toBe(0);
        expect(wiring.storedSessionCountOf(1)).toBe(1);
        expect(wiring.events.namesHeard()).toEqual([]);
    });
});

describe("Auth.createUser() and the transactions around it", () =>
{
    test("with no transaction, the user is inserted now, outside any transaction, and UserCreatedEvent is dispatched once it stands", async () =>
    {
        const wiring = await AuthTestWiring.create();

        await wiring.auth.createUser(TestUsersTable.newUser({ email: "grace@example.test", firstName: "Grace" }));

        expect(wiring.database.statementTexts()).toHaveLength(1);
        expect(wiring.database.statementTexts()[0]).toStartWith("insert into \"users\"");
        expect(wiring.events.namesHeard()).toEqual(["UserCreatedEvent"]);
    });

    test("inside the one read-write transaction on the users table's connection, the insert joins it, and the event is held until it has committed", async () =>
    {
        const wiring = await AuthTestWiring.create();
        const heardInside: (readonly string[])[] = [];

        await wiring.database.manager.connection().transaction(async () =>
        {
            await wiring.auth.createUser(TestUsersTable.newUser({ email: "grace@example.test", firstName: "Grace" }));
            heardInside.push([...wiring.events.namesHeard()]);
        });

        expect(wiring.database.statementTexts()).toEqual(["begin", expect.stringMatching(/^insert into "users"/) as unknown as string, "commit"]);
        expect(heardInside).toEqual([[]]);
        expect(wiring.events.onlyEventOf(UserCreatedEvent).userId).toBe(101);
    });

    test("inside such a transaction that rolls back, the insert joined it, and no event is dispatched, during it or after", async () =>
    {
        const wiring = await AuthTestWiring.create();
        const heardInside: (readonly string[])[] = [];

        await FailureCapture.rejection(async () => await wiring.database.manager.connection().transaction(async () =>
        {
            await wiring.auth.createUser(TestUsersTable.newUser({ email: "grace@example.test", firstName: "Grace" }));
            heardInside.push([...wiring.events.namesHeard()]);

            throw new Error("the caller's own work failed");
        }));

        expect(wiring.database.statementTexts()).toEqual(["begin", expect.stringMatching(/^insert into "users"/) as unknown as string, "rollback"]);
        expect(heardInside).toEqual([[]]);
        expect(wiring.events.namesHeard()).toEqual([]);
    });

    test.each(SHAPES_A_USERS_WRITE_CANNOT_JOIN)("inside %s it is refused with AuthInTransactionError (%s): nothing is hashed, inserted or dispatched", async (shape, expectedRefusal) =>
    {
        const wiring = await AuthTestWiring.create({ heldUsers: [TestUsersTable.heldRow()] });

        const refusal = await refusalInsideRequest(
            wiring,
            shape,
            async () => await wiring.auth.createUser(TestUsersTable.newUser({ email: "grace@example.test", password: PASSWORD, firstName: "Grace" }))
        );

        expectRefusal(refusal, "Auth.createUser()", expectedRefusal);
        expect(wiring.database.statementTexts().some((statementText) => statementText.startsWith("insert into \"users\""))).toBe(false);
        expect(wiring.hashes.hashCount).toBe(0);
        expect(wiring.events.namesHeard()).toEqual([]);
    });
});

describe("Auth.deleteUser() and the transactions around it", () =>
{
    test("with no transaction, the delete runs in a transaction of its own, and the sessions are revoked and the event dispatched once it has committed", async () =>
    {
        const wiring = await wiringWithAccounts();
        const heardWhenCommitWasSent: (readonly string[])[] = [];

        await wiring.sessionWiring.withSession({ userId: 1 });
        AuthStatementAnswers.userDeleted(wiring.database, 1);
        wiring.database.whileAnsweringNextStatementContaining("commit", () =>
        {
            heardWhenCommitWasSent.push([...wiring.events.namesHeard()]);
        });

        await wiring.auth.deleteUser(1 as AuthUserId);

        expect(wiring.database.statementTexts()[0]).toBe("begin");
        expect(heardWhenCommitWasSent).toEqual([[]]);
        expect(wiring.events.namesHeard()).toEqual(["SessionsRevokedEvent", "UserDeletedEvent"]);
    });

    test("inside the one read-write transaction on the users table's connection, it joins it, and the sessions are revoked and the event dispatched only once it has committed", async () =>
    {
        const wiring = await wiringWithAccounts();
        const insideTheTransaction: { readonly sessions: number; readonly heard: readonly string[] }[] = [];

        await wiring.sessionWiring.withSession({ userId: 1 });
        AuthStatementAnswers.userDeleted(wiring.database, 1);

        await wiring.database.manager.connection().transaction(async () =>
        {
            await wiring.auth.deleteUser(1 as AuthUserId);
            insideTheTransaction.push({ sessions: wiring.storedSessionCountOf(1), heard: [...wiring.events.namesHeard()] });
        });

        expect(wiring.database.statementTexts().filter((statementText) => statementText === "begin")).toHaveLength(1);
        expect(insideTheTransaction).toEqual([{ sessions: 1, heard: [] }]);
        expect(wiring.storedSessionCountOf(1)).toBe(0);
        expect(wiring.events.namesHeard()).toEqual(["SessionsRevokedEvent", "UserDeletedEvent"]);
    });

    test("inside such a transaction that rolls back, the user's session stays and no event is dispatched", async () =>
    {
        const wiring = await wiringWithAccounts();

        await wiring.sessionWiring.withSession({ userId: 1 });
        AuthStatementAnswers.userDeleted(wiring.database, 1);

        await FailureCapture.rejection(async () => await wiring.database.manager.connection().transaction(async () =>
        {
            await wiring.auth.deleteUser(1 as AuthUserId);

            throw new Error("the caller's own work failed");
        }));

        expect(wiring.database.statementTexts().at(-1)).toBe("rollback");
        expect(wiring.storedSessionCountOf(1)).toBe(1);
        expect(wiring.events.namesHeard()).toEqual([]);
    });

    test("with soft deletes, a retirement inside a transaction that rolls back was sent inside it, and the user is still signed in", async () =>
    {
        const wiring = await wiringWithAccounts({ usersTable: TestUsersTable.withSoftDeletes });
        const client = wiring.client();

        await client.signIn(AuthTestWiring.SIGN_IN_PATH, "ada@example.test", PASSWORD);
        AuthStatementAnswers.userRetired(wiring.database, 1);

        await FailureCapture.rejection(async () => await wiring.database.manager.connection().transaction(async () =>
        {
            await wiring.auth.deleteUser(1 as AuthUserId);

            throw new Error("the caller's own work failed");
        }));

        // One transaction, the caller's, held the retirement, and it rolled back.
        expect(wiring.database.statementTexts().filter((statementText) => statementText === "begin")).toHaveLength(1);
        expect(wiring.database.statementTexts().some((statementText) => statementText.startsWith("update \"users\" set \"deleted_at\""))).toBe(true);
        expect(wiring.database.statementTexts()).not.toContain("commit");
        expect(wiring.database.statementTexts().at(-1)).toBe("rollback");
        expect(((await (await client.send("GET", "/whoami")).response.json()) as WhoAmI).id).toBe(1);
        expect(wiring.events.namesHeard()).not.toContain("UserDeletedEvent");
    });

    test.each(SHAPES_A_USERS_WRITE_CANNOT_JOIN)("inside %s it is refused with AuthInTransactionError (%s): nothing is deleted, no session is revoked and nothing is dispatched", async (shape, expectedRefusal) =>
    {
        const wiring = await wiringWithAccounts();

        await wiring.sessionWiring.withSession({ userId: 1 });

        const refusal = await refusalInsideRequest(wiring, shape, async () => await wiring.auth.deleteUser(1 as AuthUserId));

        expectRefusal(refusal, "Auth.deleteUser()", expectedRefusal);
        expect(authTableStatementCount(wiring)).toBe(0);
        expect(wiring.storedSessionCountOf(1)).toBe(1);
        expect(wiring.events.namesHeard()).toEqual([]);
    });

    test("a revocation that fails in the work held for the COMMIT follows the transaction's own setting: logged, by default, with the delete and its event standing", async () =>
    {
        const wiring = await wiringWithAccounts();

        await wiring.sessionWiring.withSession({ userId: 1 });
        wiring.sessionStore.failNext("deleteForUser", new Error("the session store could not be reached"));
        AuthStatementAnswers.userDeleted(wiring.database, 1);

        const committed = await wiring.database.manager.connection().transaction(async () =>
        {
            return await wiring.auth.deleteUser(1 as AuthUserId);
        });

        await flushTestLogger();

        const errorRecords = wiring.log.records().filter((record) => record.level === LogLevel.ERROR);

        expect(committed).toBe(true);
        expect(wiring.events.namesHeard()).toEqual(["UserDeletedEvent"]);
        expect(errorRecords.map((record) => record.channel)).toEqual(["Auth", "Database"]);
        expect(errorRecords[1]?.message).toContain("the commit stood");
    });

    test("under afterCommitHookFailure \"throw\", a revocation that fails in the work held for the COMMIT is thrown from the caller's transaction as AfterCommitHookError, once the delete has stood and its event has gone out", async () =>
    {
        const wiring = await wiringWithAccounts({ fakeDatabase: { transactions: { afterCommitHookFailure: AfterCommitHookFailureMode.Throw } } });
        const revocationFailure = new Error("the session store could not be reached");

        await wiring.sessionWiring.withSession({ userId: 1 });
        wiring.sessionStore.failNext("deleteForUser", revocationFailure);
        AuthStatementAnswers.userDeleted(wiring.database, 1);

        const thrown = await FailureCapture.rejection(async () => await wiring.database.manager.connection().transaction(async () =>
        {
            return await wiring.auth.deleteUser(1 as AuthUserId);
        }), AfterCommitHookError);

        await flushTestLogger();

        const errorRecords = wiring.log.records().filter((record) => record.level === LogLevel.ERROR);

        expect(thrown.cause).toBe(revocationFailure);
        expect(wiring.database.statementTexts()).toContain("commit");
        expect(wiring.database.statementTexts()).not.toContain("rollback");
        expect(wiring.events.namesHeard()).toEqual(["UserDeletedEvent"]);
        // Auth logs the revocation it could not make. The Database module
        // logs nothing of its own, since the transaction throws instead.
        expect(errorRecords.map((record) => record.channel)).toEqual(["Auth"]);
    });
});

describe("auth email and the transactions around the call that asks for it", () =>
{
    test("with auth.mail.queued on, a reset link asked for inside a transaction is not refused: it is handed to the queue, whose own contract places it", async () =>
    {
        const wiring = await wiringWithAccounts({ auth: QUEUED_AUTH_CONFIG });

        await wiring.database.manager.connection().transaction(async () =>
        {
            await Passwords.sendResetLink("ada@example.test");
        });

        expect(wiring.jobs.pushes.map((push) => [push.route, push.jobClass, push.payload])).toEqual([
            ["application-queue", SendAuthMailJob, { kind: "password-reset", userId: 1 }],
        ]);
        expect(wiring.mailDriver.sentMails).toEqual([]);
    });

    test("with auth.mail.queued on and the sync connection, a reset link asked for inside a transaction is made and sent at its COMMIT, and nothing is made, sent or dispatched while it is open", async () =>
    {
        const wiring = await wiringWithAccounts({ auth: QUEUED_AUTH_CONFIG, queueModule: AuthModuleQueue.Module });
        const whileOpen: ResetLinkProgress[] = [];

        wiring.database.whileAnsweringNextStatementContaining("commit", () =>
        {
            whileOpen.push(resetLinkProgressOf(wiring));
        });

        await wiring.database.manager.connection().transaction(async () =>
        {
            await Passwords.sendResetLink("ada@example.test");
            whileOpen.push(resetLinkProgressOf(wiring));
        });

        // Once inside the transaction's work, and once as its COMMIT is answered.
        expect(whileOpen).toEqual([NOTHING_DONE_YET, NOTHING_DONE_YET]);
        expect(resetLinkProgressOf(wiring)).toEqual({ linksMade: 1, mailsSent: 1, eventsHeard: ["PasswordResetRequestedEvent"] });
        expect(AuthMailReading.lastSentTo(wiring.mailDriver.sentMails, "ada@example.test").kind).toBe(AuthMailKind.PasswordReset);
    });

    test("with auth.mail.queued on and the sync connection, a reset mail the mailer refuses at the COMMIT is reported once by the queue and not thrown: the link made for it is deleted and no event goes out", async () =>
    {
        const wiring = await wiringWithAccounts({ auth: QUEUED_AUTH_CONFIG, queueModule: AuthModuleQueue.Module });
        const whileOpen: ResetLinkProgress[] = [];

        wiring.mailDriver.failNextSendWith(new Error("The mail server refused the message on purpose."));
        wiring.database.whileAnsweringNextStatementContaining("commit", () =>
        {
            whileOpen.push(resetLinkProgressOf(wiring));
        });

        await wiring.database.manager.connection().transaction(async () =>
        {
            await Passwords.sendResetLink("ada@example.test");
        });
        await flushTestLogger();

        const madeLink = wiring.database.insertedRowsSoFar().find((insertedRow) => insertedRow.tableName === "reset_tokens");
        const linkDeletions = wiring.database.statementsContaining('delete from "reset_tokens" where "reset_tokens"."id" = $1');
        const errorRecords = wiring.log.records().filter((record) => record.level === LogLevel.ERROR);

        expect(whileOpen).toEqual([NOTHING_DONE_YET]);
        expect(linkDeletions.map((statement) => statement.parameters)).toEqual([[madeLink?.cells.get("id")]]);
        expect(resetLinkProgressOf(wiring)).toEqual({ linksMade: 1, mailsSent: 0, eventsHeard: [] });
        expect(errorRecords.map((record) => [record.channel, record.context["job"], record.context["connection"]]))
            .toEqual([["Queue", "SendAuthMailJob", "sync"]]);
    });

    test("with auth.mail.queued on and the sync connection, a reset link asked for inside a transaction on another connection waits for that transaction's COMMIT, and is then made and sent", async () =>
    {
        const wiring = await wiringWithAccounts({
            auth: QUEUED_AUTH_CONFIG,
            queueModule: AuthModuleQueue.Module,
            fakeDatabase: { extraConnections: { secondary: SECONDARY_CONNECTION } },
        });
        const whileOpen: ResetLinkProgress[] = [];

        wiring.database.whileAnsweringNextStatementContaining("commit", () =>
        {
            whileOpen.push(resetLinkProgressOf(wiring));
        });

        await wiring.database.manager.connection("secondary").transaction(async () =>
        {
            await Passwords.sendResetLink("ada@example.test");
            whileOpen.push(resetLinkProgressOf(wiring));
        });

        expect(wiring.database.statementsOn("secondary").map((statement) => statement.text)).toEqual(["begin", "commit"]);
        // Once inside the transaction's work, and once as its COMMIT is answered.
        expect(whileOpen).toEqual([NOTHING_DONE_YET, NOTHING_DONE_YET]);
        expect(resetLinkProgressOf(wiring)).toEqual({ linksMade: 1, mailsSent: 1, eventsHeard: ["PasswordResetRequestedEvent"] });
        expect(AuthMailReading.lastSentTo(wiring.mailDriver.sentMails, "ada@example.test").kind).toBe(AuthMailKind.PasswordReset);
    });

    test("with auth.mail.queued on and no transaction, the email is handed to the queue at once, as one job carrying the kind and the user's id", async () =>
    {
        const wiring = await wiringWithAccounts({ auth: QUEUED_AUTH_CONFIG });

        await Passwords.sendResetLink("ada@example.test");

        expect(wiring.jobs.pushes.map((push) => [push.jobClass, push.payload])).toEqual([[SendAuthMailJob, { kind: "password-reset", userId: 1 }]]);
        expect(wiring.mailDriver.sentMails).toEqual([]);
    });

    test.each(SHAPES_REFUSING_EVERY_CALL.map(([shape, expectedRefusal]) => [
        shape,
        expectedRefusal === AuthTransactionRefusal.InsideTransaction ? AuthTransactionRefusal.DirectMailInsideTransaction : expectedRefusal,
    ] as const))("with auth.mail.queued off, a reset link asked for inside %s is refused with AuthInTransactionError (%s), and nothing is read or sent", async (shape, expectedRefusal) =>
    {
        const wiring = await wiringWithAccounts();

        const refusal = await refusalInsideRequest(wiring, shape, async () => await Passwords.sendResetLink("ada@example.test"));

        expectRefusal(refusal, "Passwords.sendResetLink()", expectedRefusal);
        expect(authTableStatementCount(wiring)).toBe(0);
        expect(wiring.mailDriver.sentMails).toEqual([]);
    });

    test("with auth.mail.queued off and no transaction, the reset email is sent inside the call", async () =>
    {
        const wiring = await wiringWithAccounts();

        await Passwords.sendResetLink("ada@example.test");

        expect(wiring.mailDriver.sentMails).toHaveLength(1);
        expect(wiring.jobs.pushes).toEqual([]);
    });

    // An email sent inside a transaction cannot be taken back by its
    // rollback, so each call is refused before any address is looked up,
    // and the refusal is the same for an address with an account and one
    // without.
    test.each([
        ["Passwords.sendResetLink()", "an address with an account", async () => await Passwords.sendResetLink("ada@example.test")],
        ["Passwords.sendResetLink()", "an address with no account", async () => await Passwords.sendResetLink("nobody@example.test")],
        ["MagicLinks.send()", "an address with an account", async () => await MagicLinks.send("ada@example.test")],
        ["EmailVerification.send()", "a user", async () => await EmailVerification.send(TestUsersTable.appBuiltUser({ id: 1 }))],
        ["Passwords.sendFirstPasswordLink()", "a user", async () => await Passwords.sendFirstPasswordLink(1 as AuthUserId)],
    ] as const)("with auth.mail.queued off, %s for %s inside a transaction is refused, naming the setting, before anything is read", async (call, _subject, sendInside) =>
    {
        const wiring = await wiringWithAccounts();

        const refusal = await refusalInside(wiring, TransactionShape.Open, sendInside);

        expectRefusal(refusal, call, AuthTransactionRefusal.DirectMailInsideTransaction);
        expect(refusal.message).toContain("set auth.mail.queued to true");
        expect(authTableStatementCount(wiring)).toBe(0);
        expect(wiring.mailDriver.sentMails).toEqual([]);
        expect(wiring.jobs.pushes).toEqual([]);
    });
});

describe("the reads, which run anywhere", () =>
{
    test("Passwords.verify() inside a transaction on the users table's connection is not refused, reads through that transaction, and answers true for the user's password", async () =>
    {
        const wiring = await wiringWithAccounts();

        const isUsersPassword = await wiring.database.manager.connection().transaction(async () => await Passwords.verify(1 as AuthUserId, PASSWORD));

        expect(isUsersPassword).toBe(true);
        expect(wiring.database.statementTexts()[0]).toBe("begin");
        expect(wiring.database.statementTexts()[1]).toContain("from \"users\" where \"users\".\"id\" = $1");
        expect(wiring.database.statementTexts()[2]).toBe("commit");
    });

    test("the finders inside a transaction read through it", async () =>
    {
        const wiring = await wiringWithAccounts();

        const found = await wiring.database.manager.connection().transaction(async () => await wiring.auth.findUserByEmail("ada@example.test"));

        expect(TestUsersTable.rowOf(found).id).toBe(1);
        expect(wiring.database.statementTexts()).toEqual(["begin", expect.stringContaining("from \"users\" where \"users\".\"email\" = $1") as unknown as string, "commit"]);
    });

    test("Auth.installationStatus() inside a transaction is not refused, and answers", async () =>
    {
        const wiring = await wiringWithAccounts();

        const status = await wiring.database.manager.connection().transaction(async () => await wiring.auth.installationStatus());

        expect(status.installed).toBe(false);
    });

    test("Auth.installationStatus() inside a transaction on the users table's connection reads every table it asks about through that transaction", async () =>
    {
        const wiring = await wiringWithAccounts();

        await wiring.database.manager.connection().transaction(async () => await wiring.auth.installationStatus());

        // The fake lists each connection's statements together, so a read
        // sent on a connection other than the transaction's would be
        // listed after its COMMIT.
        const sent = wiring.database.statements();
        const tablesRead = sent.slice(1, -1).map((statement) => statement.parameters[0]);

        expect([sent[0]?.text, sent.at(-1)?.text]).toEqual(["begin", "commit"]);
        expect(tablesRead.toSorted()).toEqual(["\"email_verification_codes\"", "\"magic_login_links\"", "\"reset_tokens\"", "\"sessions\"", "\"users\""]);
    });
});
