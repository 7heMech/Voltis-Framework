import { describe, expect, test } from "bun:test";
import { EmailVerification } from "@voltis/modules/Auth/EmailVerification";
import { AuthTransactionRefusal } from "@voltis/modules/Auth/Enums/AuthTransactionRefusal";
import { VerificationCodeState } from "@voltis/modules/Auth/Enums/VerificationCodeState";
import { VerificationSendOutcome } from "@voltis/modules/Auth/Enums/VerificationSendOutcome";
import { AuthInTransactionError } from "@voltis/modules/Auth/Errors/AuthInTransactionError";
import { AuthMailNotConfiguredError } from "@voltis/modules/Auth/Errors/AuthMailNotConfiguredError";
import { AuthMailNotSentError } from "@voltis/modules/Auth/Errors/AuthMailNotSentError";
import { UserNotFoundError } from "@voltis/modules/Auth/Errors/UserNotFoundError";
import { EmailVerifiedEvent } from "@voltis/modules/Auth/Events/EmailVerifiedEvent";
import { UserDeletedEvent } from "@voltis/modules/Auth/Events/UserDeletedEvent";
import { InvalidVerificationCodeException } from "@voltis/modules/Auth/Exceptions/InvalidVerificationCodeException";
import type { AuthUser } from "@voltis/modules/Auth/Types/AuthUser";
import type { VerificationCodeStatus } from "@voltis/modules/Auth/Types/VerificationCodeStatus";
import type { DatabaseRow } from "@voltis/modules/Database/Types/DatabaseRow";
import type { Instant } from "@voltis/modules/DateTime/Instant";
import type { HttpResponse } from "@voltis/modules/Http/HttpResponse";
import type { RouteContext } from "@voltis/modules/Http/Routing/Types/RouteHandler";
import { FailureCapture } from "@voltis/modules/Testing/Internal/Assertions/FailureCapture";
import { AuthMailReading } from "@voltis/modules/Testing/Internal/Auth/AuthMailReading";
import { AuthModuleBoot, AuthModuleQueue } from "@voltis/modules/Testing/Internal/Auth/AuthModuleBoot";
import { AuthTestWiring } from "@voltis/modules/Testing/Internal/Auth/AuthTestWiring";
import type { AuthTestWiringOptions } from "@voltis/modules/Testing/Internal/Auth/AuthTestWiring";
import { TestUsersTable } from "@voltis/modules/Testing/Internal/Auth/TestUsersTable";
import type { FakeOrmInsertedRow } from "@voltis/modules/Testing/Internal/Database/FakeOrmDatabase";

/**
 * `EmailVerifier`, behind the `EmailVerification` facade, wired as a
 * booted app wires it: the code it mails, the code typed back in by the
 * account's own signed-in user, and `codeStatus()`, which a verify page
 * reads. Verifying is what proves the person holding a session also
 * holds the mailbox, so a code that another account could type in, that
 * could be guessed past its five tries, or that is stored as anything
 * but a password-style hash would let an account claim an address that
 * is not its own.
 *
 * The cases pin the three answers of `send()`, the code's life and how
 * it is stored, every reading of what was typed, the wrong tries and
 * the gap they and an unsent code leave, how `codeStatus()` reads a
 * row, and a code whose email could not be sent inside the request, by
 * the call itself or by the queued job a `sync` connection runs inside
 * the call. The fake database evaluates no condition beyond a select's
 * first, does not fill a row's `created_at`, and changes nothing an
 * UPDATE or a DELETE sends, so a case scripts what Postgres answers and
 * pins the statement where its SQL is the defence; the live tier shows
 * Postgres counting the tries and reading the newest row.
 */

const PASSWORD = "correct horse battery staple";

const CAROL = "carol@example.test";

const DAVE = "dave@example.test";

const MINUTE_MS = 60_000;

/** A code no user is sent, made only of characters a code can hold. */
const WRONG_CODE = "2222-2222";

/** What the code check, the gap and the status read are found by among the statements a call sends. */
const CODE_CHECK_FRAGMENT = '"email_verification_codes"."code_hash" is not null and';

const GAP_READ_FRAGMENT = 'select exists (select "email_verification_codes"';

const WRONG_TRY_COUNT_FRAGMENT = 'update "email_verification_codes" set "failed_attempts"';

const STATUS_READ_FRAGMENT = '"email_verification_codes"."expires_at" is not null and "email_verification_codes"."expires_at" > now()';

/** The status a verify page reads, as plain values. */
type StatusAnswer = {
    readonly codeState: VerificationCodeState;
    readonly codeIssuedAtMs: number;
    readonly codeExpiresAtMs: number | null;
} | null;

AuthTestWiring.installIsolation();

/** Mails the signed-in user a code, as an app's "send me a code" route does, answering what it did. */
async function sendCodeToSignedInUser(context: RouteContext): Promise<HttpResponse>
{
    const sent = await EmailVerification.send(context.auth.userOrFail());

    return context.response.json({ outcome: sent.outcome });
}

/** Verifies the signed-in user's address with the posted code, as an app's verify route does. */
async function verifySignedInUser(context: RouteContext): Promise<HttpResponse>
{
    const body = await context.request.json<{ code: string }>();

    await EmailVerification.verify(context.auth.userOrFail(), body.code);

    return context.response.noContent();
}

/** Answers how the signed-in user's code stands, as a verify page reads it. */
async function showSignedInUsersCodeStatus(context: RouteContext): Promise<HttpResponse>
{
    return context.response.json({ status: plainStatusOf(await EmailVerification.codeStatus(context.auth.userOrFail())) });
}

/** A status as plain values, its times as milliseconds since the epoch. */
function plainStatusOf(status: VerificationCodeStatus | null): StatusAnswer
{
    return status === null
        ? null
        : {
            codeState: status.codeState,
            codeIssuedAtMs: status.codeIssuedAt.toEpochMilliseconds(),
            codeExpiresAtMs: status.codeExpiresAt === null ? null : status.codeExpiresAt.toEpochMilliseconds(),
        };
}

/**
 * A wiring whose fake database holds Carol, id 1, and Dave, id 2, each
 * with a hash of `PASSWORD` and an address not yet verified unless a
 * case says otherwise, and the routes the cases send requests to.
 */
async function wiringWithCarolAndDave(
    carol: { readonly isVerified?: boolean } = {},
    options: AuthTestWiringOptions = {}
): Promise<AuthTestWiring>
{
    const wiring = await AuthTestWiring.create(options);
    const passwordHash = await wiring.hashes.make(PASSWORD);

    wiring.database.hold(TestUsersTable.TABLE_NAME, [
        TestUsersTable.heldRow({ id: 1, email: CAROL, firstName: "Carol", passwordHash: passwordHash, emailVerifiedAt: carol.isVerified === true ? TestUsersTable.STORED_AT : null }),
        TestUsersTable.heldRow({ id: 2, email: DAVE, firstName: "Dave", passwordHash: passwordHash, emailVerifiedAt: null }),
    ]);
    wiring.signInRoute();
    wiring.authRoute("POST", "/verify/send", sendCodeToSignedInUser);
    wiring.authRoute("POST", "/verify", verifySignedInUser);
    wiring.authRoute("GET", "/verify/status", showSignedInUsersCodeStatus);
    wiring.hashes.resetCounts();

    return wiring;
}

/** The user the module hands back for `userId`. Fails loud when it finds none. */
async function userNumbered(wiring: AuthTestWiring, userId: number): Promise<AuthUser>
{
    const user = await wiring.auth.findUser(userId);

    if (user === null)
    {
        throw new Error(`The fake database holds no user ${String(userId)}.`);
    }

    return user;
}

/** Mails Carol a code inside the call, and answers the code her email carried, as it shows it. */
async function mailedCodeOfCarol(wiring: AuthTestWiring): Promise<string>
{
    expect((await EmailVerification.send(await userNumbered(wiring, 1))).outcome).toBe(VerificationSendOutcome.Requested);

    const code = AuthMailReading.lastSentTo(wiring.mailDriver.sentMails, CAROL).code;

    if (code === null)
    {
        throw new Error("Carol's verification email carried no code.");
    }

    return code;
}

/** The rows the INSERTs put in the codes table, in order. */
function insertedCodeRows(wiring: AuthTestWiring): readonly FakeOrmInsertedRow[]
{
    return wiring.database.insertedRowsSoFar().filter((inserted) => inserted.tableName === "email_verification_codes");
}

/** Whether any statement marked an address verified. */
function wasAnyAddressMarkedVerified(wiring: AuthTestWiring): boolean
{
    return wiring.database.statementsContaining('update "users" set "email_verified_at"').length > 0;
}

/** Answers the next count of a wrong try as Postgres does once the code has had `wrongTries` of them. */
function answerWrongTryCount(wiring: AuthTestWiring, wrongTries: number): void
{
    wiring.database.reshapeAnswerToNextStatementContaining(WRONG_TRY_COUNT_FRAGMENT, () => ({
        rows: [{ c0: wrongTries }],
        affectedCount: 1,
        columnNames: ["c0"],
    }));
}

/** Answers the next `count` reads of the gap as Postgres does once two minutes have passed since the last mailed code. */
function answerGapAsPassed(wiring: AuthTestWiring, count: number): void
{
    for (let read = 0; read < count; read += 1)
    {
        wiring.database.reshapeAnswerToNextStatementContaining(GAP_READ_FRAGMENT, () => ({ rows: [{ c0: false }], affectedCount: 1, columnNames: ["c0"] }));
    }
}

/**
 * Answers the next check of a typed code with the code row an INSERT
 * made: Postgres reads the user's newest usable code, while the fake
 * hands back the first row it holds for the user.
 */
function answerCodeCheckWith(wiring: AuthTestWiring, codeRow: FakeOrmInsertedRow): void
{
    wiring.database.reshapeAnswerToNextStatementContaining(CODE_CHECK_FRAGMENT, () => ({
        rows: [{ c0: codeRow.cells.get("id") ?? null, c1: codeRow.cells.get("code_hash") ?? null }],
        affectedCount: 1,
        columnNames: ["c0", "c1"],
    }));
}

/**
 * Answers the next status read with what Postgres gives for the newest
 * row: the row the fake holds, with the two cells it cannot give, the
 * `created_at` the database fills in and the usable test it does not
 * evaluate (the statement's fourth column, `c3`), and any of the row's
 * own cells a case replaces.
 */
function answerStatusRead(
    wiring: AuthTestWiring,
    reading: { readonly isCodeUsable: boolean; readonly createdAt: Instant; readonly expiresAt?: Instant | null; readonly sendFailedAt?: Instant | null }
): void
{
    wiring.database.reshapeAnswerToNextStatementContaining(STATUS_READ_FRAGMENT, (answer) => ({
        rows: answer.rows.slice(0, 1).map((row) => ({
            ...row,
            c0: reading.createdAt,
            ...(reading.expiresAt === undefined ? {} : { c1: reading.expiresAt }),
            ...(reading.sendFailedAt === undefined ? {} : { c2: reading.sendFailedAt }),
            c3: reading.isCodeUsable,
        }) as DatabaseRow),
        affectedCount: Math.min(answer.rows.length, 1),
        columnNames: ["c0", "c1", "c2", "c3"],
    }));
}

/** Carol's wiring, with the mailer made to refuse her code's email. */
async function wiringWhoseMailerRefuses(): Promise<AuthTestWiring>
{
    const wiring = await wiringWithCarolAndDave();

    wiring.mailDriver.failNextSendWith(new Error("The mail server refused the message on purpose."));

    return wiring;
}

/**
 * Carol's wiring with auth mail queued on the `sync` connection, whose
 * job sends each email inside the call that queues it, and the mailer
 * made to refuse the first email that job sends.
 */
async function wiringWhoseMailerRefusesTheQueuedJob(): Promise<AuthTestWiring>
{
    const wiring = await wiringWithCarolAndDave({}, {
        queueModule: AuthModuleQueue.Module,
        auth: { ...AuthModuleBoot.DEFAULT_AUTH_CONFIG, mail: { queued: true } },
    });

    wiring.mailDriver.failNextSendWith(new Error("The mail server refused the message on purpose."));

    return wiring;
}

/** Values a user id cannot be for a table with a `bigint` key, each run as no query. */
const IDS_OUTSIDE_THE_BIGINT_DOMAIN: readonly (readonly [string, unknown])[] = [
    ["one past the largest bigint", "9223372036854775808"],
    ["text that is no number", "carol"],
    ["a fraction", 1.5],
    ["null", null],
];

describe("EmailVerification.send()", () =>
{
    test("for an address not yet verified, answers `requested` and mails a code of two groups of four, with a link to the verify page that carries nothing", async () =>
    {
        const wiring = await wiringWithCarolAndDave();

        expect(await EmailVerification.send(await userNumbered(wiring, 1))).toEqual({ outcome: VerificationSendOutcome.Requested });

        const codeMail = AuthMailReading.lastSentTo(wiring.mailDriver.sentMails, CAROL);

        expect(codeMail.kind).toBe("email-verification");
        expect(codeMail.code).toMatch(/^[2-9A-HJKMNP-Z]{4}-[2-9A-HJKMNP-Z]{4}$/u);
        expect(codeMail.link).toBe(`${AuthTestWiring.APPLICATION_URL}/verify-email`);
    });

    test("the code lasts fifteen minutes, an expiry the INSERT computes from the database's clock", async () =>
    {
        const wiring = await wiringWithCarolAndDave();

        await mailedCodeOfCarol(wiring);

        const [codeInsert] = wiring.database.statementsContaining('insert into "email_verification_codes"');

        expect(AuthMailReading.lastSentTo(wiring.mailDriver.sentMails, CAROL).expiresAtMs).toBe(AuthTestWiring.FROZEN_AT.toEpochMilliseconds() + 15 * MINUTE_MS);
        expect(codeInsert?.text).toContain("now() + $6::interval");
        expect(codeInsert?.parameters[5]).toBe("PT900S");
    });

    test("the codes table is given a password-style hash of the code, and no statement binds the code itself", async () =>
    {
        const wiring = await wiringWithCarolAndDave();
        const code = await mailedCodeOfCarol(wiring);
        const storedHash = String(insertedCodeRows(wiring)[0]?.cells.get("code_hash"));
        const boundValues = wiring.database.statements().flatMap((statement) => statement.parameters);

        expect(storedHash).toStartWith("$argon2id$");
        expect(await wiring.hashes.verify(code.replace("-", ""), storedHash)).toBe(true);
        expect(boundValues).not.toContain(code);
        expect(boundValues).not.toContain(code.replace("-", ""));
    });

    test("asked for again within the two minutes, it answers `too-soon` and sends and stores nothing", async () =>
    {
        const wiring = await wiringWithCarolAndDave();

        await mailedCodeOfCarol(wiring);

        expect(await EmailVerification.send(await userNumbered(wiring, 1))).toEqual({ outcome: VerificationSendOutcome.TooSoon });
        expect(wiring.mailDriver.sentMails).toHaveLength(1);
        expect(insertedCodeRows(wiring)).toHaveLength(1);
    });

    test("for an address already verified, it answers `already-verified`, and makes and sends nothing", async () =>
    {
        const wiring = await wiringWithCarolAndDave({ isVerified: true });

        expect(await EmailVerification.send(await userNumbered(wiring, 1))).toEqual({ outcome: VerificationSendOutcome.AlreadyVerified });
        expect(wiring.mailDriver.sentMails).toEqual([]);
        expect(insertedCodeRows(wiring)).toEqual([]);
    });

    test("for a user no longer there, it throws UserNotFoundError and sends nothing", async () =>
    {
        const wiring = await wiringWithCarolAndDave();

        await FailureCapture.rejection(async () => await EmailVerification.send(TestUsersTable.appBuiltUser({ id: 99 })), UserNotFoundError);

        expect(wiring.mailDriver.sentMails).toEqual([]);
    });

    test("sent inside the call, it is refused inside a database transaction, naming auth.mail.queued, before the user is read", async () =>
    {
        const wiring = await wiringWithCarolAndDave();
        const carolUser = await userNumbered(wiring, 1);
        const startIndex = wiring.database.statements().length;

        const refusal = await FailureCapture.rejection(
            async () => await wiring.database.manager.connection().transaction(async () => await EmailVerification.send(carolUser)),
            AuthInTransactionError
        );

        expect(refusal.refusal).toBe(AuthTransactionRefusal.DirectMailInsideTransaction);
        expect(wiring.database.statements().slice(startIndex).map((statement) => statement.text)).toEqual(["begin", "rollback"]);
        expect(wiring.mailDriver.sentMails).toEqual([]);
    });

    test("with no mail class named for the verification email, it is refused with AuthMailNotConfiguredError before any query", async () =>
    {
        const wiring = await wiringWithCarolAndDave({}, { mailClasses: AuthTestWiring.mailClassesWithout("emailVerification") });

        const refusal = await FailureCapture.rejection(async () => await EmailVerification.send(TestUsersTable.appBuiltUser({ id: 1 })), AuthMailNotConfiguredError);

        expect(refusal.declarationKey).toBe("emailVerification");
        expect(wiring.database.statements()).toEqual([]);
    });
});

describe("EmailVerification.verify() — the code, typed in by its account's signed-in user", () =>
{
    test("the right code, typed in lower case with a space for the hyphen, is answered 204 and marks the address verified", async () =>
    {
        const wiring = await wiringWithCarolAndDave();
        const carol = await wiring.signedInClient(CAROL, PASSWORD);

        await carol.send("POST", "/verify/send");

        const code = String(AuthMailReading.lastSentTo(wiring.mailDriver.sentMails, CAROL).code);
        const verified = await carol.send("POST", "/verify", { json: { code: ` ${code.toLowerCase().replace("-", " ")} ` } });
        const [markedVerified] = wiring.database.statementsContaining('update "users" set "email_verified_at"');

        expect(verified.response.status).toBe(204);
        expect(markedVerified?.text).toContain('where "users"."id" = $3 and "users"."email_verified_at" is null');
        expect(markedVerified?.parameters[2]).toBe(1);
    });

    test.each([
        ["as it was mailed", (code: string) => code],
        ["in lower case", (code: string) => code.toLowerCase()],
        ["without its hyphen", (code: string) => code.replace("-", "")],
        ["with a space for its hyphen", (code: string) => code.replace("-", " ")],
        ["with spaces and a tab around it", (code: string) => ` \t${code} `],
        ["with a space between every character", (code: string) => [...code.replace("-", "")].join(" ")],
    ] as const)("the right code typed %s verifies the address", async (_label, retype) =>
    {
        const wiring = await wiringWithCarolAndDave();
        const code = await mailedCodeOfCarol(wiring);

        await EmailVerification.verify(await userNumbered(wiring, 1), retype(code));

        expect(wasAnyAddressMarkedVerified(wiring)).toBe(true);
    });

    test("dispatches EmailVerifiedEvent once, and deletes the code by its row's id, so it works once", async () =>
    {
        const wiring = await wiringWithCarolAndDave();
        const code = await mailedCodeOfCarol(wiring);
        const codeRowId = insertedCodeRows(wiring)[0]?.cells.get("id");

        await EmailVerification.verify(await userNumbered(wiring, 1), code);

        const codeDeletions = wiring.database.statementsContaining('delete from "email_verification_codes" where "email_verification_codes"."id" = $1');

        expect(wiring.events.onlyEventOf(EmailVerifiedEvent).userId).toBe(1);
        expect(codeDeletions.map((statement) => statement.parameters)).toEqual([[codeRowId]]);
    });

    test("a code whose user's row the write found already verified dispatches no EmailVerifiedEvent", async () =>
    {
        const wiring = await wiringWithCarolAndDave();
        const code = await mailedCodeOfCarol(wiring);

        // Postgres changes no row once another request verified the address.
        wiring.database.answerNoRowsToNextStatementContaining('update "users" set "email_verified_at"');
        await EmailVerification.verify(await userNumbered(wiring, 1), code);

        expect(wiring.events.eventsOf(EmailVerifiedEvent)).toEqual([]);
    });

    test("an address already verified resolves whatever is typed, reads no code, and dispatches nothing", async () =>
    {
        const wiring = await wiringWithCarolAndDave({ isVerified: true });
        const carol = await wiring.signedInClient(CAROL, PASSWORD);

        const answered = await carol.send("POST", "/verify", { json: { code: "not a code at all" } });

        expect(answered.response.status).toBe(204);
        expect(wiring.database.statementsContaining('from "email_verification_codes"')).toEqual([]);
        expect(wasAnyAddressMarkedVerified(wiring)).toBe(false);
        expect(wiring.events.eventsOf(EmailVerifiedEvent)).toEqual([]);
    });

    test("a guest is answered 401, and no code is read", async () =>
    {
        const wiring = await wiringWithCarolAndDave();

        const refused = await wiring.client().send("POST", "/verify", { json: { code: WRONG_CODE } });

        expect(refused.response.status).toBe(401);
        expect(wiring.database.statementsContaining("email_verification_codes")).toEqual([]);
    });

    test("inside a database transaction, it is refused with AuthInTransactionError before any code is read", async () =>
    {
        const wiring = await wiringWithCarolAndDave();
        const carolUser = await userNumbered(wiring, 1);

        const refusal = await FailureCapture.rejection(
            async () => await wiring.database.manager.connection().transaction(async () => await EmailVerification.verify(carolUser, WRONG_CODE)),
            AuthInTransactionError
        );

        expect([refusal.call, refusal.refusal]).toEqual(["EmailVerification.verify()", AuthTransactionRefusal.InsideTransaction]);
        expect(wiring.database.statementsContaining("email_verification_codes")).toEqual([]);
    });

    test("for a user no longer there, it throws UserNotFoundError once the transaction that found no row has ended", async () =>
    {
        const wiring = await wiringWithCarolAndDave();

        await FailureCapture.rejection(async () => await EmailVerification.verify(TestUsersTable.appBuiltUser({ id: 99 }), WRONG_CODE), UserNotFoundError);

        expect(wiring.database.statementsContaining("email_verification_codes")).toEqual([]);
    });
});

describe("EmailVerification.verify() — another account's code", () =>
{
    test("a code typed in by another signed-in user is refused as needing a new code, and verifies neither account", async () =>
    {
        const wiring = await wiringWithCarolAndDave();
        const carol = await wiring.signedInClient(CAROL, PASSWORD);
        const dave = await wiring.signedInClient(DAVE, PASSWORD);

        await carol.send("POST", "/verify/send");

        const carolsCode = AuthMailReading.lastSentTo(wiring.mailDriver.sentMails, CAROL).code;
        const refused = await dave.send("POST", "/verify", { json: { code: carolsCode } });

        expect(refused.response.status).toBe(422);
        expect((await refused.response.json() as { errors: unknown }).errors).toEqual({ code: [InvalidVerificationCodeException.NEW_CODE_NEEDED_MESSAGE] });
        expect(wasAnyAddressMarkedVerified(wiring)).toBe(false);
    });

    test("it is checked against the typing user's own codes alone, so it uses up no try of the code's owner", async () =>
    {
        const wiring = await wiringWithCarolAndDave();
        const carol = await wiring.signedInClient(CAROL, PASSWORD);
        const dave = await wiring.signedInClient(DAVE, PASSWORD);

        await carol.send("POST", "/verify/send");
        await dave.send("POST", "/verify", { json: { code: AuthMailReading.lastSentTo(wiring.mailDriver.sentMails, CAROL).code } });

        const [codeCheck] = wiring.database.statementsContaining(CODE_CHECK_FRAGMENT);

        expect(codeCheck?.text).toContain('where "email_verification_codes"."user_id" = $1');
        expect(codeCheck?.parameters[0]).toBe(2);
        expect(wiring.database.statementsContaining(WRONG_TRY_COUNT_FRAGMENT)).toEqual([]);
    });

    test("it reads only a code mailed to the address the account holds now, so a code mailed before the address changed verifies nothing", async () =>
    {
        const wiring = await wiringWithCarolAndDave();

        await mailedCodeOfCarol(wiring);
        await FailureCapture.rejection(async () => await EmailVerification.verify(await userNumbered(wiring, 1), WRONG_CODE));

        const [codeCheck] = wiring.database.statementsContaining(CODE_CHECK_FRAGMENT);

        expect(codeCheck?.text).toContain('"email_verification_codes"."purpose" = $2 and "email_verification_codes"."email" = $3');
        expect(codeCheck?.parameters.slice(1, 3)).toEqual(["verify-current-address", CAROL]);
    });
});

describe("EmailVerification.verify() — wrong codes, and the five tries", () =>
{
    test("a wrong code is answered 422 on the code field, saying to try again, and raises the code's count of wrong tries in one statement", async () =>
    {
        const wiring = await wiringWithCarolAndDave();
        const carol = await wiring.signedInClient(CAROL, PASSWORD);

        await carol.send("POST", "/verify/send");
        answerWrongTryCount(wiring, 1);

        const refused = await carol.send("POST", "/verify", { json: { code: WRONG_CODE } });
        const wrongTryCounts = wiring.database.statementsContaining(WRONG_TRY_COUNT_FRAGMENT);

        expect(refused.response.status).toBe(422);
        expect((await refused.response.json() as { errors: unknown }).errors).toEqual({ code: [InvalidVerificationCodeException.WRONG_CODE_MESSAGE] });
        expect(wrongTryCounts.map((statement) => statement.text)).toEqual([
            'update "email_verification_codes" set "failed_attempts" = "email_verification_codes"."failed_attempts" + 1 ' +
                'where "email_verification_codes"."id" = $1 returning "email_verification_codes"."failed_attempts" as "c0"',
        ]);
    });

    test("the answer is decided inside the transaction and thrown after it commits, so a wrong try's count stands", async () =>
    {
        const wiring = await wiringWithCarolAndDave();

        await mailedCodeOfCarol(wiring);

        const startIndex = wiring.database.statements().length;

        answerWrongTryCount(wiring, 1);
        await FailureCapture.rejection(async () => await EmailVerification.verify(await userNumbered(wiring, 1), WRONG_CODE), InvalidVerificationCodeException);

        const verifyStatements = wiring.database.statements().slice(startIndex).map((statement) => statement.text);

        expect(verifyStatements.at(-1)).toBe("commit");
        expect(verifyStatements).not.toContain("rollback");
    });

    test.each([
        ["text that is no code", "hello"],
        ["one character short", "2345-678"],
        ["one character over", "2345-67899"],
        ["a zero, which no code holds", "2345-6780"],
        ["a letter O, which no code holds", "2345-678O"],
        ["a one, which no code holds", "2345-6781"],
        ["a letter I, which no code holds", "2345-678I"],
        ["a letter L, which no code holds", "2345-678L"],
        ["the empty string", ""],
        ["a number", 23_456_789],
        ["null", null],
    ] as const)("what cannot be a code (%s) is answered as a wrong code, reads no code and uses up no try", async (_label, typed) =>
    {
        const wiring = await wiringWithCarolAndDave();

        await mailedCodeOfCarol(wiring);

        const refusal = await FailureCapture.rejection(
            async () => await EmailVerification.verify(await userNumbered(wiring, 1), typed as string),
            InvalidVerificationCodeException
        );

        expect(refusal.needsNewCode).toBe(false);
        expect(wiring.database.statementsContaining(CODE_CHECK_FRAGMENT)).toEqual([]);
        expect(wiring.database.statementsContaining(WRONG_TRY_COUNT_FRAGMENT)).toEqual([]);
    });

    test("five wrong tries: the first four say to try again, and the fifth, which used up the last, says a new code is needed", async () =>
    {
        const wiring = await wiringWithCarolAndDave();
        const carolUser = await userNumbered(wiring, 1);
        const messages: string[] = [];

        await mailedCodeOfCarol(wiring);

        for (let wrongTries = 1; wrongTries <= 5; wrongTries += 1)
        {
            answerWrongTryCount(wiring, wrongTries);

            const refusal = await FailureCapture.rejection(async () => await EmailVerification.verify(carolUser, WRONG_CODE), InvalidVerificationCodeException);

            messages.push(refusal.message);
        }

        expect(messages).toEqual([
            ...Array.from({ length: 4 }, () => InvalidVerificationCodeException.WRONG_CODE_MESSAGE),
            InvalidVerificationCodeException.NEW_CODE_NEEDED_MESSAGE,
        ]);
    });

    test("the check reads only a code with tries left under auth.verification.maxAttempts, so one whose tries are used up is never compared", async () =>
    {
        const wiring = await wiringWithCarolAndDave({}, { auth: { ...AuthModuleBoot.DEFAULT_AUTH_CONFIG, verification: { maxAttempts: 3 } } });

        await mailedCodeOfCarol(wiring);
        await FailureCapture.rejection(async () => await EmailVerification.verify(await userNumbered(wiring, 1), WRONG_CODE));

        const [codeCheck] = wiring.database.statementsContaining(CODE_CHECK_FRAGMENT);

        expect(codeCheck?.text).toContain('"email_verification_codes"."expires_at" > now() and "email_verification_codes"."failed_attempts" < $4');
        expect(codeCheck?.parameters[3]).toBe(3);
    });

    test("the try that uses up the last one keeps the code's row: no statement deletes it, so it goes on holding back the next code", async () =>
    {
        const wiring = await wiringWithCarolAndDave();
        const carolUser = await userNumbered(wiring, 1);

        await mailedCodeOfCarol(wiring);
        answerWrongTryCount(wiring, 5);

        const refusal = await FailureCapture.rejection(async () => await EmailVerification.verify(carolUser, WRONG_CODE), InvalidVerificationCodeException);

        expect(refusal.needsNewCode).toBe(true);
        expect(wiring.database.statementsContaining('delete from "email_verification_codes" where "email_verification_codes"."id"')).toEqual([]);
        expect(await EmailVerification.send(carolUser)).toEqual({ outcome: VerificationSendOutcome.TooSoon });
    });

    test("once its tries are used up, the right code is answered as needing a new one, and verifies nothing", async () =>
    {
        const wiring = await wiringWithCarolAndDave();
        const code = await mailedCodeOfCarol(wiring);

        // Postgres reads no code once the last try is used up.
        wiring.database.answerNoRowsToNextStatementContaining(CODE_CHECK_FRAGMENT);

        const refusal = await FailureCapture.rejection(async () => await EmailVerification.verify(await userNumbered(wiring, 1), code), InvalidVerificationCodeException);

        expect(refusal.needsNewCode).toBe(true);
        expect(wasAnyAddressMarkedVerified(wiring)).toBe(false);
        expect(wiring.events.eventsOf(EmailVerifiedEvent)).toEqual([]);
    });

    test("a code whose tries are used up still holds back the next one: the gap counts a mailed code whatever its tries", async () =>
    {
        const wiring = await wiringWithCarolAndDave();

        await mailedCodeOfCarol(wiring);

        expect(await EmailVerification.send(await userNumbered(wiring, 1))).toEqual({ outcome: VerificationSendOutcome.TooSoon });

        const [gapRead] = wiring.database.statementsContaining(GAP_READ_FRAGMENT);

        expect(gapRead?.text.split(" where ")[1]).toBe(
            '"email_verification_codes"."user_id" = $1 and "email_verification_codes"."purpose" = any($2) and ' +
                '"email_verification_codes"."send_failed_at" is null and "email_verification_codes"."created_at" > (now() - $3::interval)) as "c0"'
        );
        expect(wiring.mailDriver.sentMails).toHaveLength(1);
    });

    test("once the gap has passed, a new code is sent, replacing the user's earlier codes, and it verifies the address", async () =>
    {
        const wiring = await wiringWithCarolAndDave();
        const carolUser = await userNumbered(wiring, 1);

        await mailedCodeOfCarol(wiring);
        answerGapAsPassed(wiring, 2);

        const newCode = await mailedCodeOfCarol(wiring);
        const codeWrites = wiring.database.writeStatements().filter((statementText) => statementText.includes('"email_verification_codes"'));

        expect(codeWrites.slice(-2).map((statementText) => statementText.split(" where ")[0]?.split(" (")[0])).toEqual([
            'delete from "email_verification_codes"',
            'insert into "email_verification_codes"',
        ]);

        const newCodeRow = insertedCodeRows(wiring)[1];

        if (newCodeRow === undefined)
        {
            throw new Error("The second send inserted no code.");
        }

        answerCodeCheckWith(wiring, newCodeRow);
        await EmailVerification.verify(carolUser, newCode);

        expect(wiring.events.onlyEventOf(EmailVerifiedEvent).userId).toBe(1);
    });
});

describe("EmailVerification.codeStatus()", () =>
{
    test("answers null before any code was asked for", async () =>
    {
        const wiring = await wiringWithCarolAndDave();

        expect(await EmailVerification.codeStatus(await userNumbered(wiring, 1))).toBeNull();
    });

    test("reads a mailed code as `usable`, with the time it was made and the time it stops working, a code's life later", async () =>
    {
        const wiring = await wiringWithCarolAndDave();

        await mailedCodeOfCarol(wiring);
        answerStatusRead(wiring, { isCodeUsable: true, createdAt: AuthTestWiring.FROZEN_AT });

        expect(plainStatusOf(await EmailVerification.codeStatus(await userNumbered(wiring, 1)))).toEqual({
            codeState: VerificationCodeState.Usable,
            codeIssuedAtMs: AuthTestWiring.FROZEN_AT.toEpochMilliseconds(),
            codeExpiresAtMs: AuthTestWiring.FROZEN_AT.toEpochMilliseconds() + 15 * MINUTE_MS,
        });
    });

    test("answers its three fields and nothing else, and the time it stops working is the one the email was given", async () =>
    {
        const wiring = await wiringWithCarolAndDave();

        await mailedCodeOfCarol(wiring);
        answerStatusRead(wiring, { isCodeUsable: true, createdAt: AuthTestWiring.FROZEN_AT });

        const status = await EmailVerification.codeStatus(await userNumbered(wiring, 1));

        expect(Object.keys(status ?? {}).sort()).toEqual(["codeExpiresAt", "codeIssuedAt", "codeState"]);
        expect(status?.codeExpiresAt?.toEpochMilliseconds()).toBe(AuthMailReading.lastSentTo(wiring.mailDriver.sentMails, CAROL).expiresAtMs ?? Number.NaN);
    });

    test("read by the user's id alone, and inside a database transaction, it answers the same", async () =>
    {
        const wiring = await wiringWithCarolAndDave();

        await mailedCodeOfCarol(wiring);
        answerStatusRead(wiring, { isCodeUsable: true, createdAt: AuthTestWiring.FROZEN_AT });

        const byUser = plainStatusOf(await EmailVerification.codeStatus(await userNumbered(wiring, 1)));

        answerStatusRead(wiring, { isCodeUsable: true, createdAt: AuthTestWiring.FROZEN_AT });

        const byIdAlone = plainStatusOf(await EmailVerification.codeStatus(TestUsersTable.appBuiltUser({ id: 1 })));

        answerStatusRead(wiring, { isCodeUsable: true, createdAt: AuthTestWiring.FROZEN_AT });

        const insideTransaction = await wiring.database.manager.connection().transaction(async () =>
            plainStatusOf(await EmailVerification.codeStatus(TestUsersTable.appBuiltUser({ id: 1 })))
        );

        expect(byIdAlone).toEqual(byUser);
        expect(insideTransaction).toEqual(byUser);
    });

    test("a second request within the two minutes is `too-soon`, stores no code, and the code still reads as the first one", async () =>
    {
        const wiring = await wiringWithCarolAndDave();

        await mailedCodeOfCarol(wiring);

        expect((await EmailVerification.send(await userNumbered(wiring, 1))).outcome).toBe(VerificationSendOutcome.TooSoon);
        expect(insertedCodeRows(wiring)).toHaveLength(1);

        answerStatusRead(wiring, { isCodeUsable: true, createdAt: AuthTestWiring.FROZEN_AT });

        expect((await EmailVerification.codeStatus(await userNumbered(wiring, 1)))?.codeExpiresAt?.toEpochMilliseconds())
            .toBe(AuthMailReading.lastSentTo(wiring.mailDriver.sentMails, CAROL).expiresAtMs ?? Number.NaN);
    });

    test("the usable test counts the code's wrong tries against auth.verification.maxAttempts and its expiry against the database's clock", async () =>
    {
        const wiring = await wiringWithCarolAndDave({}, { auth: { ...AuthModuleBoot.DEFAULT_AUTH_CONFIG, verification: { maxAttempts: 3 } } });

        await mailedCodeOfCarol(wiring);
        answerStatusRead(wiring, { isCodeUsable: true, createdAt: AuthTestWiring.FROZEN_AT });
        await EmailVerification.codeStatus(await userNumbered(wiring, 1));

        const [statusRead] = wiring.database.statementsContaining(STATUS_READ_FRAGMENT);

        expect(statusRead?.text).toContain('"email_verification_codes"."expires_at" > now() and "email_verification_codes"."failed_attempts" < $1 as "c3"');
        expect(statusRead?.parameters[0]).toBe(3);
    });

    test("a row the database reads as no longer usable, expired or out of tries, reads `no-longer-usable`, with its times kept", async () =>
    {
        const wiring = await wiringWithCarolAndDave();

        await mailedCodeOfCarol(wiring);
        answerStatusRead(wiring, { isCodeUsable: false, createdAt: AuthTestWiring.FROZEN_AT });

        expect(plainStatusOf(await EmailVerification.codeStatus(await userNumbered(wiring, 1)))).toEqual({
            codeState: VerificationCodeState.NoLongerUsable,
            codeIssuedAtMs: AuthTestWiring.FROZEN_AT.toEpochMilliseconds(),
            codeExpiresAtMs: AuthTestWiring.FROZEN_AT.toEpochMilliseconds() + 15 * MINUTE_MS,
        });
    });

    test("answers null for a verified address, even while a code of its own still works, and reads no code", async () =>
    {
        const wiring = await wiringWithCarolAndDave({ isVerified: true });

        wiring.database.hold("email_verification_codes", [{ id: "a-code-row", user_id: 1, email: CAROL, purpose: "verify-current-address" }]);

        expect(await EmailVerification.codeStatus(await userNumbered(wiring, 1))).toBeNull();
        expect(wiring.database.statementsContaining("email_verification_codes")).toEqual([]);
    });

    test("reads the user's newest row: the read orders by creation, newest first, and takes one", async () =>
    {
        const wiring = await wiringWithCarolAndDave();

        await EmailVerification.codeStatus(await userNumbered(wiring, 1));

        const [statusRead] = wiring.database.statementsContaining(STATUS_READ_FRAGMENT);

        expect(statusRead?.text).toEndWith('order by "email_verification_codes"."created_at" desc limit $5');
        expect(statusRead?.parameters[4]).toBe(1);
    });

    test("reads only a code mailed to the address the account holds now, so one mailed to an address it moved away from is not this address's", async () =>
    {
        const wiring = await wiringWithCarolAndDave();

        await EmailVerification.codeStatus(await userNumbered(wiring, 1));

        const [statusRead] = wiring.database.statementsContaining(STATUS_READ_FRAGMENT);

        expect(statusRead?.text).toContain('and "email_verification_codes"."email" = $4');
        expect(statusRead?.parameters[3]).toBe(CAROL);
    });

    test("a user who does not exist throws UserNotFoundError", async () =>
    {
        await wiringWithCarolAndDave();

        await FailureCapture.rejection(async () => await EmailVerification.codeStatus(TestUsersTable.appBuiltUser({ id: 99 })), UserNotFoundError);
    });

    test.each(IDS_OUTSIDE_THE_BIGINT_DOMAIN)("an id no user could have (%s) throws UserNotFoundError, and runs no query", async (_label, userId) =>
    {
        const wiring = await wiringWithCarolAndDave();

        await FailureCapture.rejection(async () => await EmailVerification.codeStatus(TestUsersTable.appBuiltUser({ id: userId })), UserNotFoundError);

        expect(wiring.database.statements()).toEqual([]);
    });

    test("a guest's verify page is answered 401", async () =>
    {
        const wiring = await wiringWithCarolAndDave();

        expect((await wiring.client().send("GET", "/verify/status")).response.status).toBe(401);
    });
});

describe("a verification code whose email could not be sent inside the request", () =>
{
    test("the call answers `send-failed`, with AuthMailNotSentError whose cause is what the mailer threw", async () =>
    {
        const wiring = await wiringWhoseMailerRefuses();

        const sent = await EmailVerification.send(await userNumbered(wiring, 1));

        expect(sent.outcome).toBe(VerificationSendOutcome.SendFailed);
        expect("error" in sent ? sent.error : null).toBeInstanceOf(AuthMailNotSentError);
        expect(("error" in sent ? sent.error.cause : null) as Error | null).toEqual(new Error("The mail server refused the message on purpose."));
    });

    test("its row is kept for the account's address, its code and expiry cleared and the failure's time set, and nothing deletes it", async () =>
    {
        const wiring = await wiringWhoseMailerRefuses();

        await EmailVerification.send(await userNumbered(wiring, 1));

        const codeRow = insertedCodeRows(wiring)[0];
        const failureRecords = wiring.database.statementsContaining('update "email_verification_codes" set "code_hash"');

        expect(codeRow?.cells.get("email")).toBe(CAROL);
        expect(failureRecords.map((statement) => [statement.text, statement.parameters])).toEqual([[
            'update "email_verification_codes" set "code_hash" = $1, "expires_at" = $2, "send_failed_at" = now() where "email_verification_codes"."id" = $3',
            [null, null, codeRow?.cells.get("id")],
        ]]);
        expect(wiring.database.statementsContaining('delete from "email_verification_codes" where "email_verification_codes"."id"')).toEqual([]);
    });

    test("codeStatus() reads such a row as `send-failed`, with no time it stops working", async () =>
    {
        const wiring = await wiringWhoseMailerRefuses();

        await EmailVerification.send(await userNumbered(wiring, 1));
        answerStatusRead(wiring, { isCodeUsable: false, createdAt: AuthTestWiring.FROZEN_AT, expiresAt: null, sendFailedAt: AuthTestWiring.FROZEN_AT });

        expect(plainStatusOf(await EmailVerification.codeStatus(await userNumbered(wiring, 1)))).toEqual({
            codeState: VerificationCodeState.SendFailed,
            codeIssuedAtMs: AuthTestWiring.FROZEN_AT.toEpochMilliseconds(),
            codeExpiresAtMs: null,
        });
    });

    test("it verifies nothing: the check reads only a row that holds a code, so whatever is typed is answered as needing a new code", async () =>
    {
        const wiring = await wiringWhoseMailerRefuses();

        await EmailVerification.send(await userNumbered(wiring, 1));

        // Postgres reads no code from a row whose code was cleared.
        wiring.database.answerNoRowsToNextStatementContaining(CODE_CHECK_FRAGMENT);

        const refusal = await FailureCapture.rejection(async () => await EmailVerification.verify(await userNumbered(wiring, 1), "2345-6789"), InvalidVerificationCodeException);

        expect(refusal.needsNewCode).toBe(true);
        expect(wiring.database.statementsContaining(CODE_CHECK_FRAGMENT)[0]?.text).toContain('"email_verification_codes"."code_hash" is not null');
        expect(wasAnyAddressMarkedVerified(wiring)).toBe(false);
    });

    test("asking again at once is not held back, since the gap counts only codes whose email was sent, and the new mail arrives", async () =>
    {
        const wiring = await wiringWhoseMailerRefuses();
        const carolUser = await userNumbered(wiring, 1);

        await EmailVerification.send(carolUser);

        // Postgres finds no mailed code within the gap.
        answerGapAsPassed(wiring, 2);

        expect(await EmailVerification.send(carolUser)).toEqual({ outcome: VerificationSendOutcome.Requested });
        expect(wiring.database.statementsContaining(GAP_READ_FRAGMENT).every((gapRead) => gapRead.text.includes('"email_verification_codes"."send_failed_at" is null'))).toBe(true);
        expect(AuthMailReading.lastSentTo(wiring.mailDriver.sentMails, CAROL).kind).toBe("email-verification");
    });

    test("the new code takes the failed row's place, the user's earlier codes deleted before it is inserted, and it verifies the address", async () =>
    {
        const wiring = await wiringWhoseMailerRefuses();
        const carolUser = await userNumbered(wiring, 1);

        await EmailVerification.send(carolUser);
        answerGapAsPassed(wiring, 2);

        const newCode = await mailedCodeOfCarol(wiring);
        const codeWrites = wiring.database.writeStatements().filter((statementText) => statementText.includes('"email_verification_codes"'));
        const newCodeRow = insertedCodeRows(wiring)[1];

        expect(codeWrites.slice(-2).map((statementText) => statementText.split(" where ")[0]?.split(" (")[0])).toEqual([
            'delete from "email_verification_codes"',
            'insert into "email_verification_codes"',
        ]);

        if (newCodeRow === undefined)
        {
            throw new Error("The second send inserted no code.");
        }

        answerCodeCheckWith(wiring, newCodeRow);
        await EmailVerification.verify(carolUser, newCode);

        expect(wiring.events.onlyEventOf(EmailVerifiedEvent).userId).toBe(1);
    });
});

describe("a verification code whose email the queued job could not send, on a sync connection", () =>
{
    test("asking again at once is answered `requested`, and the code the next job mails replaces the failed row and verifies the address", async () =>
    {
        const wiring = await wiringWhoseMailerRefusesTheQueuedJob();
        const carolUser = await userNumbered(wiring, 1);

        expect((await EmailVerification.send(carolUser)).outcome).toBe(VerificationSendOutcome.SendFailed);

        const startIndex = wiring.database.statements().length;

        // Postgres leaves the failed row out of the gap, where the call
        // reads it and where the job reads it again under the lock.
        answerGapAsPassed(wiring, 2);

        const askedAgain = await EmailVerification.send(carolUser);
        const newCode = AuthMailReading.lastSentTo(wiring.mailDriver.sentMails, CAROL).code;
        const [failedRow, newRow] = insertedCodeRows(wiring);
        const codeWritesOfTheNextJob = wiring.database.statements().slice(startIndex)
            .filter((statement) => /^(insert into|delete from) "email_verification_codes"/u.test(statement.text));

        expect(askedAgain).toEqual({ outcome: VerificationSendOutcome.Requested });
        expect(wiring.database.statementsContaining('update "email_verification_codes" set "code_hash"').map((statement) => statement.parameters.at(-1)))
            .toEqual([failedRow?.cells.get("id")]);
        expect(codeWritesOfTheNextJob.map((statement) => [statement.text.split(" where ")[0]?.split(" (")[0], statement.parameters.slice(0, 2)])).toEqual([
            ['delete from "email_verification_codes"', [1, "verify-current-address"]],
            ['insert into "email_verification_codes"', [newRow?.cells.get("id"), 1]],
        ]);

        if (newRow === undefined || newCode === null)
        {
            throw new Error("The job that ran after the failed send mailed no code.");
        }

        answerCodeCheckWith(wiring, newRow);
        await EmailVerification.verify(carolUser, newCode);

        expect(wiring.events.onlyEventOf(EmailVerifiedEvent).userId).toBe(1);
    });
});

describe("deleting a user removes their verification codes", () =>
{
    test("Auth.deleteUser() on a users table with soft deletes retires the row and keeps it, and deletes the user's codes and links with it", async () =>
    {
        const wiring = await AuthTestWiring.create({ usersTable: TestUsersTable.withSoftDeletes });

        wiring.database.hold(TestUsersTable.TABLE_NAME, [TestUsersTable.heldRow({ id: 1, email: CAROL, emailVerifiedAt: null, deletedAt: null })]);
        wiring.database.reshapeAnswerToNextStatementContaining('update "users" set "deleted_at"', () => ({ rows: [{ c0: 1 }], affectedCount: 1, columnNames: ["c0"] }));

        expect(await wiring.auth.deleteUser(1)).toBe(true);

        const deletion = wiring.database.statements().map((statement) => statement.text.split(" where ")[0]);

        expect(deletion).toEqual([
            "begin",
            'update "users" set "deleted_at" = $1, "updated_at" = $2',
            'delete from "reset_tokens"',
            'delete from "magic_login_links"',
            'delete from "email_verification_codes"',
            "commit",
        ]);
        expect(wiring.events.onlyEventOf(UserDeletedEvent).wasRetired).toBe(true);
    });
});
