import { beforeAll, describe, expect, test } from "bun:test";
import { Auth } from "@voltis/modules/Auth/Auth";
import { EmailChangeRequestOutcome } from "@voltis/modules/Auth/Enums/EmailChangeRequestOutcome";
import { PendingEmailChangeCodeState } from "@voltis/modules/Auth/Enums/PendingEmailChangeCodeState";
import { VerificationCodePurpose } from "@voltis/modules/Auth/Enums/VerificationCodePurpose";
import { EmailChangedEvent } from "@voltis/modules/Auth/Events/EmailChangedEvent";
import { EmailChangeRequestedEvent } from "@voltis/modules/Auth/Events/EmailChangeRequestedEvent";
import { EmailTakenException } from "@voltis/modules/Auth/Exceptions/EmailTakenException";
import { EmailUnchangedException } from "@voltis/modules/Auth/Exceptions/EmailUnchangedException";
import { IncorrectPasswordException } from "@voltis/modules/Auth/Exceptions/IncorrectPasswordException";
import { InvalidVerificationCodeException } from "@voltis/modules/Auth/Exceptions/InvalidVerificationCodeException";
import { AuthLinkTokenFormat } from "@voltis/modules/Auth/Links/AuthLinkTokenFormat";
import { AllowWritesWhileImpersonatingMiddleware } from "@voltis/modules/Auth/Middleware/AllowWritesWhileImpersonatingMiddleware";
import { Passwords } from "@voltis/modules/Auth/Passwords";
import type { AuthMailClasses } from "@voltis/modules/Auth/Types/AuthMailClasses";
import type { AuthUser } from "@voltis/modules/Auth/Types/AuthUser";
import type { ConfirmEmailChangeOptions } from "@voltis/modules/Auth/Types/ConfirmEmailChangeOptions";
import type { EmailChangeRequestReport } from "@voltis/modules/Auth/Types/EmailChangeRequestReport";
import type { EmailChangeResendReport } from "@voltis/modules/Auth/Types/EmailChangeResendReport";
import type { RequestEmailChangeInput } from "@voltis/modules/Auth/Types/RequestEmailChangeInput";
import { PropsListingEmailChangeCodeMail } from "@voltis/modules/Auth/tests/fixtures/auth-app/modules/EmailChangeCases/Application/Mail/PropsListingEmailChangeCodeMail";
import { PropsListingEmailChangeNoticeMail } from "@voltis/modules/Auth/tests/fixtures/auth-app/modules/EmailChangeCases/Application/Mail/PropsListingEmailChangeNoticeMail";
import { UniqueViolationError } from "@voltis/modules/Database/Errors/UniqueViolationError";
import { Duration } from "@voltis/modules/DateTime/Duration";
import type { HttpResponse } from "@voltis/modules/Http/HttpResponse";
import type { RouteContext } from "@voltis/modules/Http/Routing/Types/RouteHandler";
import { LogLevel } from "@voltis/modules/Logging/LogLevel";
import type { LogRecord } from "@voltis/modules/Logging/LogRecord";
import { MailRejectedError } from "@voltis/modules/Mail/Errors/MailRejectedError";
import type { OutgoingMail } from "@voltis/modules/Mail/Types/OutgoingMail";
import { SessionFrameworkKeys } from "@voltis/modules/Session/Internal/SessionFrameworkKeys";
import { AuthMailReading } from "@voltis/modules/Testing/Internal/Auth/AuthMailReading";
import { AuthModuleBoot, AuthModuleQueue } from "@voltis/modules/Testing/Internal/Auth/AuthModuleBoot";
import { AuthStatementAnswers } from "@voltis/modules/Testing/Internal/Auth/AuthStatementAnswers";
import { AuthTestWiring } from "@voltis/modules/Testing/Internal/Auth/AuthTestWiring";
import type { AuthTestWiringOptions } from "@voltis/modules/Testing/Internal/Auth/AuthTestWiring";
import type { SignedInClient } from "@voltis/modules/Testing/Internal/Auth/SignedInClient";
import { TestUsersTable } from "@voltis/modules/Testing/Internal/Auth/TestUsersTable";
import { TestVerificationCodes } from "@voltis/modules/Testing/Internal/Auth/TestVerificationCodes";
import type { HeldVerificationCodeRowValues } from "@voltis/modules/Testing/Internal/Auth/TestVerificationCodes";
import type { HeldUserRowValues } from "@voltis/modules/Testing/Internal/Auth/TestUsersTable";
import { FakeOrmDatabase } from "@voltis/modules/Testing/Internal/Database/FakeOrmDatabase";
import type { FakeOrmStatement } from "@voltis/modules/Testing/Internal/Database/FakeOrmDatabase";
import { CountingHashManager } from "@voltis/modules/Testing/Internal/Hashing/CountingHashManager";
import { recordsCapturedOnChannel } from "@voltis/modules/Testing/Internal/Logging/LoggingTestHelpers";
import type { SentRequest } from "@voltis/modules/Testing/Internal/Session/SessionKernelHarness";

/**
 * The change of email address a signed-in person makes for themselves,
 * through `context.auth`: asking for it, confirming it with the code
 * mailed to the new address, and reading, re-sending and cancelling the
 * change that waits for its code.
 *
 * Every request goes through the real HTTP kernel behind the web group's
 * middleware, with the real Auth, Session and Mail modules, over the
 * fake database. A case pins what the module decides and does: the
 * order of its refusals, each outcome, the session and the user's other
 * sessions after a change, the events, the mail, and the text of the
 * statements whose conditions are the defence (the gap between two
 * codes, a code's life and tries, the address written in one
 * statement). Where a case needs what Postgres makes of a statement, it
 * scripts that statement's answer; the live tier shows the same against
 * a real database.
 *
 * Most cases send auth mail inside the call. The rest queue it on the
 * real Queue module's `sync` connection, whose job runs inside the call
 * that queues it, and pin what the call does with that job: the email
 * is sent before the call answers, a send that failed is answered as
 * `send-failed` rather than thrown, and the failure is reported once,
 * by the job, naming no address.
 */

const PASSWORD = "correct horse battery staple";
const WRONG_PASSWORD = "not the password at all";

const ADA_ID = 1;
const ADA_EMAIL = "ada@example.test";
const NEW_EMAIL = "ada.new@example.test";
const OTHER_NEW_EMAIL = "ada.other@example.test";

const BOB_ID = 2;
const BOB_EMAIL = "bob@example.test";
const BOB_NEW_EMAIL = "bob.new@example.test";
const BOB_STAMP = "2b7c9d1e-3f4a-4b5c-8d6e-7f8091a2b3c4";

/** The stamp the scripted write of an address hands back when it replaces the user's, as `gen_random_uuid()::text` would. */
const NEW_STAMP = "9a8b7c6d-5e4f-4a3b-8c2d-1e0f9a8b7c6d";

/** The code a waiting change holds the hash of, as its eight characters, and as an email shows it. */
const CODE = "K7QM4XTP";
const SHOWN_CODE = "K7QM-4XTP";

/** A code of the right shape that is not `CODE`. */
const WRONG_CODE = "27QM-4XTP";

/** The code the change waiting for Bob holds the hash of. */
const BOB_CODE = "PX4T-MQ7K";

const WAITING_CHANGE_ID = "5c1e9f2a-7b3d-4e6f-9a0b-1c2d3e4f5a6b";
const RENEWED_CHANGE_ID = "6d2f0a3b-8c4e-4f7a-8b1c-2d3e4f5a6b7c";
const RESET_LINK_ID = "7e3f1b4c-9d5a-4b8e-9c2d-3e4f5a6b7c8d";

const CODES_TABLE = TestVerificationCodes.TABLE_NAME;
const RESET_LINKS_TABLE = "reset_tokens";
const MAGIC_LINKS_TABLE = "magic_login_links";

const VERIFICATION_CODE_LIFE = Duration.ofMinutes(15);
const TWO_DAYS_MS = 2 * 24 * 60 * 60 * 1000;

/** What a code a person could have typed looks like, as an email shows it. */
const SHOWN_CODE_PATTERN = /^[2-9A-HJ-NP-Z]{4}-[2-9A-HJ-NP-Z]{4}$/u;

/** The body every unexpected failure is answered with, which names nothing of the server. */
const SERVER_ERROR_BODY = { code: "internal_server_error", message: "500 Internal Server Error" };

/** The auth config with each auth email queued as a job, which the default `sync` connection runs inside the call that queues it. */
const QUEUED_AUTH_CONFIG = { ...AuthModuleBoot.DEFAULT_AUTH_CONFIG, mail: { queued: true } };

/**
 * The alias of the read of a waiting change's sixth entry: whether its
 * code still works, which Postgres computes from the code's expiry and
 * tries, and which the fake does not evaluate.
 */
const CODE_USABILITY_ALIAS = "c5";

/** The columns the read of a user by id hands back, in the order it projects them. */
const USER_READ_COLUMNS: readonly string[] = [
    "id",
    "email",
    "email_verified_at",
    "sessions_invalidated_stamp",
    "first_name",
    "last_name",
    "created_at",
    "updated_at",
];

/** Text that only the statement it names holds, for scripting its answer or finding it among those sent. */
const StatementFragment = {
    readsUserById: "\"users\".\"first_name\" as \"c4\"",
    locksUserRow: "for update",
    asksWhetherAddressTaken: "where \"users\".\"email\" = $1 and \"users\".\"id\" <> $2",
    asksWhetherTooSoon: "select exists (select \"email_verification_codes\"",
    readsWaitingChange: "\"email_verification_codes\".\"send_failed_at\" as \"c4\"",
    checksTypedCode: "\"email_verification_codes\".\"code_hash\" as \"c2\"",
    givesWaitingChangeItsCode: "\"expires_at\" = now() + $2::interval",
    countsWrongTry: "set \"failed_attempts\" = \"email_verification_codes\".\"failed_attempts\" + 1",
    cancelsChange: "update \"email_verification_codes\" set \"purpose\"",
    recordsFailedSend: "\"send_failed_at\" = now()",
    savesChange: "insert into \"email_verification_codes\"",
    clearsEarlierChanges: "delete from \"email_verification_codes\" where \"email_verification_codes\".\"user_id\" = $1 and \"email_verification_codes\".\"purpose\" = any($2)",
} as const;

/** The six mail classes the wiring configures: the fixture's own, with the two for a change of address listing their props. */
const MAIL_CLASSES: AuthMailClasses = {
    ...AuthTestWiring.FIXTURE_MAIL_CLASSES,
    emailChangeCode: PropsListingEmailChangeCodeMail,
    emailChangeNotice: PropsListingEmailChangeNoticeMail,
};

/** The hashes the file holds rows with, made once at the fixture's settings. */
const fixtureHashes = { password: "", code: "", bobCode: "" };

/** What the route that confirms a change is sent. */
type ConfirmationBody = { readonly code: string; readonly options?: ConfirmEmailChangeOptions };

/** What the route that runs one call and reports what it threw is sent. */
type CallBody = {
    readonly call: "request" | "confirm" | "resend";
    readonly input?: RequestEmailChangeInput;
    readonly code?: string;
    readonly options?: ConfirmEmailChangeOptions;
};

/** The change that waits, as the reading route answers it: every time as milliseconds since the epoch. */
type DescribedPendingChange = {
    readonly email: string;
    readonly codeState: string;
    readonly codeAskedForAtMs: number;
    readonly codeExpiresAtMs: number | null;
    readonly expiresAtMs: number;
    readonly keys: readonly string[];
};


/** What a case states about the application and the users before Ada is signed in. */
type EmailChangeSetUp = {
    /** What Ada's row holds beyond the defaults: a verified user with `PASSWORD`. */
    readonly ada?: HeldUserRowValues;

    /** The other users the table holds. Bob, verified, with `PASSWORD`, when omitted. */
    readonly otherUsers?: readonly HeldUserRowValues[];

    /** Options of the wiring beyond the mail classes. */
    readonly wiringOptions?: AuthTestWiringOptions;
};

beforeAll(async () =>
{
    const hashes = CountingHashManager.create();

    fixtureHashes.password = await hashes.make(PASSWORD);
    fixtureHashes.code = await hashes.make(CODE);
    fixtureHashes.bobCode = await hashes.make(BOB_CODE.replace("-", ""));
});

AuthTestWiring.installIsolation();

async function establishSession(context: RouteContext): Promise<HttpResponse>
{
    const { userId } = await context.request.json<{ userId: number }>();

    await context.auth.establishSession(await Auth.findUserOrFail(userId));

    return context.response.noContent();
}

function whoAmI(context: RouteContext): HttpResponse
{
    return context.response.json({ user: serialiseUser(context.user), isAuthenticated: context.auth.isAuthenticated });
}

async function askForChange(context: RouteContext): Promise<HttpResponse>
{
    return context.response.json(serialiseReport(await context.auth.requestEmailChange(await context.request.json<RequestEmailChangeInput>())));
}

async function confirmChange(context: RouteContext): Promise<HttpResponse>
{
    const { code, options } = await context.request.json<ConfirmationBody>();
    const user = await context.auth.confirmEmailChange(code, options);

    return context.response.json({ user: serialiseUser(user), isContextUser: user === context.user });
}

async function readPendingChange(context: RouteContext): Promise<HttpResponse>
{
    const pendingChange = await context.auth.pendingEmailChange();

    return context.response.json({
        pending: pendingChange === null
            ? null
            : {
                email: pendingChange.email,
                codeState: pendingChange.codeState,
                codeAskedForAtMs: pendingChange.codeAskedForAt.toEpochMilliseconds(),
                codeExpiresAtMs: pendingChange.codeExpiresAt === null ? null : pendingChange.codeExpiresAt.toEpochMilliseconds(),
                expiresAtMs: pendingChange.expiresAt.toEpochMilliseconds(),
                keys: Object.keys(pendingChange).sort(),
            },
    });
}

async function resendCode(context: RouteContext): Promise<HttpResponse>
{
    return context.response.json(serialiseReport(await context.auth.resendEmailChangeCode()));
}

async function cancelChange(context: RouteContext): Promise<HttpResponse>
{
    await context.auth.cancelEmailChange();

    return context.response.noContent();
}

/** Answers as an app's own controller does: the outcome alone, as the starter kit's does. */
async function askForChangeAnsweringTheOutcomeAlone(context: RouteContext): Promise<HttpResponse>
{
    const report = await context.auth.requestEmailChange(await context.request.json<RequestEmailChangeInput>());

    return context.response.json({ outcome: report.outcome });
}

/** Throws the report's error when the code could not be sent, as a careless controller might. */
async function askForChangeThrowingAFailedSend(context: RouteContext): Promise<HttpResponse>
{
    const report = await context.auth.requestEmailChange(await context.request.json<RequestEmailChangeInput>());

    if (report.outcome === EmailChangeRequestOutcome.SendFailed)
    {
        throw report.error;
    }

    return context.response.json({ outcome: report.outcome });
}

/** Runs one call and answers what it threw, so a case can pin a refusal by its class and fields. */
async function runCallReportingWhatItThrew(context: RouteContext): Promise<HttpResponse>
{
    const body = await context.request.json<CallBody>();

    try
    {
        switch (body.call)
        {
            case "request":
                await context.auth.requestEmailChange(body.input ?? { email: "", currentPassword: "" });
                break;
            case "confirm":
                await context.auth.confirmEmailChange(body.code ?? "", body.options);
                break;
            case "resend":
                await context.auth.resendEmailChangeCode();
                break;
        }
    }
    catch (thrown)
    {
        return context.response.json({ thrown: serialiseThrown(thrown) });
    }

    return context.response.json({ thrown: null });
}

async function changePassword(context: RouteContext): Promise<HttpResponse>
{
    await context.auth.changePassword(await context.request.json<{ currentPassword: string; password: string }>());

    return context.response.noContent();
}

async function impersonate(context: RouteContext): Promise<HttpResponse>
{
    const { userId } = await context.request.json<{ userId: number }>();

    await context.auth.impersonate(await Auth.findUserOrFail(userId));

    return context.response.noContent();
}

function serialiseUser(user: AuthUser | null): { readonly email: string; readonly emailVerifiedAtMs: number | null } | null
{
    if (user === null)
    {
        return null;
    }

    const row = TestUsersTable.rowOf(user);

    return { email: row.email, emailVerifiedAtMs: row.emailVerifiedAt === null ? null : row.emailVerifiedAt.toEpochMilliseconds() };
}

/** A report as JSON: the outcome, and for a send that failed, the error's class, the email it was for and its cause's class. */
function serialiseReport(report: EmailChangeRequestReport | EmailChangeResendReport): Readonly<Record<string, unknown>>
{
    if (report.outcome !== EmailChangeRequestOutcome.SendFailed)
    {
        return { outcome: report.outcome, error: null };
    }

    const cause: unknown = report.error.cause;

    return {
        outcome: report.outcome,
        error: { name: report.error.name, mailKind: report.error.mailKind, causeName: cause instanceof Error ? cause.name : null },
    };
}

function serialiseThrown(thrown: unknown): Readonly<Record<string, unknown>>
{
    if (thrown instanceof Error === false)
    {
        return { name: null, message: String(thrown) };
    }

    return {
        name: thrown.name,
        message: thrown.message,
        optionName: Reflect.get(thrown, "optionName") ?? null,
        declarationKey: Reflect.get(thrown, "declarationKey") ?? null,
    };
}

function registerEmailChangeRoutes(wiring: AuthTestWiring): void
{
    wiring.webRoute("POST", "/establish", establishSession);
    wiring.webRoute("GET", "/whoami", whoAmI);
    wiring.webRoute("POST", "/email-change", askForChange).middleware(AllowWritesWhileImpersonatingMiddleware);
    wiring.webRoute("POST", "/email-change/confirm", confirmChange).middleware(AllowWritesWhileImpersonatingMiddleware);
    wiring.webRoute("GET", "/email-change", readPendingChange);
    wiring.webRoute("POST", "/email-change/resend", resendCode).middleware(AllowWritesWhileImpersonatingMiddleware);
    wiring.webRoute("POST", "/email-change/cancel", cancelChange).middleware(AllowWritesWhileImpersonatingMiddleware);
    wiring.webRoute("POST", "/email-change/outcome-only", askForChangeAnsweringTheOutcomeAlone);
    wiring.webRoute("POST", "/email-change/throwing", askForChangeThrowingAFailedSend);
    wiring.webRoute("POST", "/calls", runCallReportingWhatItThrew);
    wiring.webRoute("POST", "/change-password", changePassword);
    wiring.webRoute("POST", "/impersonate", impersonate);
}

/** Bob's row: another verified account, with `PASSWORD`. */
function bob(): HeldUserRowValues
{
    return { id: BOB_ID, email: BOB_EMAIL, passwordHash: fixtureHashes.password, sessionsInvalidatedStamp: BOB_STAMP, firstName: "Bob" };
}

/** A client signed in as the user with `userId`, through `establishSession()`. */
async function signedInAs(wiring: AuthTestWiring, userId: number): Promise<SignedInClient>
{
    const client = wiring.client();
    const established = await client.send("POST", "/establish", { json: { userId: userId } });

    expect(established.response.status).toBe(204);

    return client;
}

/**
 * The wiring with Ada and, unless a case names others, Bob in the users
 * table, the routes registered, and a client signed in as Ada. The
 * hash counts start from none.
 */
async function signedInAda(setUp: EmailChangeSetUp = {}): Promise<{ readonly wiring: AuthTestWiring; readonly client: SignedInClient }>
{
    const wiring = await AuthTestWiring.create({ mailClasses: MAIL_CLASSES, ...setUp.wiringOptions });

    wiring.database.hold(TestUsersTable.TABLE_NAME, [
        TestUsersTable.heldRow({ passwordHash: fixtureHashes.password, ...setUp.ada }),
        ...(setUp.otherUsers ?? [bob()]).map((values) => TestUsersTable.heldRow(values)),
    ]);
    registerEmailChangeRoutes(wiring);

    const client = await signedInAs(wiring, ADA_ID);

    wiring.hashes.resetCounts();

    return { wiring: wiring, client: client };
}

/** Has the fake hold a row of the codes table: by default, Ada's change to `NEW_EMAIL`, waiting with `CODE`, made now. */
function holdCodeRow(wiring: AuthTestWiring, values: HeldVerificationCodeRowValues = {}): void
{
    wiring.database.hold(CODES_TABLE, [TestVerificationCodes.heldRow({
        id: WAITING_CHANGE_ID,
        userId: ADA_ID,
        purpose: VerificationCodePurpose.ProveNewAddress,
        email: NEW_EMAIL,
        codeHash: fixtureHashes.code,
        expiresAt: AuthTestWiring.FROZEN_AT.plus(VERIFICATION_CODE_LIFE),
        ...values,
    })]);
}

/**
 * Answers the next read of a waiting change with Postgres's verdict on
 * whether its code still works: it has not expired by the database's
 * clock and has tries left.
 */
function answerCodeUsability(wiring: AuthTestWiring, isCodeUsable: boolean): void
{
    wiring.database.reshapeAnswerToNextStatementContaining(StatementFragment.readsWaitingChange, (answer) => ({
        ...answer,
        rows: answer.rows.map((row) => ({ ...row, [CODE_USABILITY_ALIAS]: isCodeUsable })),
        columnNames: [...answer.columnNames, CODE_USABILITY_ALIAS],
    }));
}

/**
 * Answers the statement that gives a waiting change its code as
 * Postgres would once it filled the row: the row's id, the address it
 * holds, and the expiry the statement computed.
 */
function answerCodeGiven(wiring: AuthTestWiring, changeId: string = WAITING_CHANGE_ID, emailAddress: string = NEW_EMAIL): void
{
    wiring.database.reshapeAnswerToNextStatementContaining(StatementFragment.givesWaitingChangeItsCode, () => ({
        rows: [{ c0: changeId, c1: emailAddress, c2: AuthTestWiring.FROZEN_AT.plus(VERIFICATION_CODE_LIFE) }],
        affectedCount: 1,
        columnNames: ["c0", "c1", "c2"],
    }));
}

/** Answers the next question whether a code for a change of address was asked for within the gap. */
function answerTooSoon(wiring: AuthTestWiring, isTooSoon: boolean): void
{
    wiring.database.reshapeAnswerToNextStatementContaining(StatementFragment.asksWhetherTooSoon, () => ({
        rows: [{ c0: isTooSoon }],
        affectedCount: 1,
        columnNames: ["c0"],
    }));
}

/** Answers the next count of a wrong try with the tries the row then holds. */
function answerWrongTryCounted(wiring: AuthTestWiring, failedAttempts: number): void
{
    wiring.database.reshapeAnswerToNextStatementContaining(StatementFragment.countsWrongTry, () => ({
        rows: [{ c0: failedAttempts }],
        affectedCount: 1,
        columnNames: ["c0"],
    }));
}

/** Answers the next read of a user by id with the row `values` describe, as Postgres holds it then. */
function answerNextUserRead(wiring: AuthTestWiring, values: HeldUserRowValues): void
{
    const row = TestUsersTable.heldRow({ passwordHash: fixtureHashes.password, ...values });

    wiring.database.reshapeAnswerToNextStatementContaining(StatementFragment.readsUserById, (answer) => ({
        ...answer,
        rows: [Object.fromEntries(answer.columnNames.map((alias, position) => [alias, row[USER_READ_COLUMNS[position] ?? ""] ?? null]))],
        affectedCount: 1,
    }));
}

/**
 * Answers the write of an address as Postgres would: the UPDATE hands
 * back the stamp it left, and the read of the user that follows finds
 * the row as the UPDATE left it.
 */
function answerAddressWritten(wiring: AuthTestWiring, rowAfter: HeldUserRowValues): void
{
    AuthStatementAnswers.addressWritten(wiring.database, rowAfter.sessionsInvalidatedStamp ?? TestUsersTable.STORED_STAMP);
    wiring.database.whileAnsweringNextStatementContaining(AuthStatementAnswers.ADDRESS_WRITE, () =>
    {
        answerNextUserRead(wiring, rowAfter);
    });
}

/** Ada's row once a change to `NEW_EMAIL` she confirmed stands. */
function adaAfterConfirmedChange(): HeldUserRowValues
{
    return { email: NEW_EMAIL, emailVerifiedAt: AuthTestWiring.FROZEN_AT, sessionsInvalidatedStamp: NEW_STAMP };
}

function indexOfStatementHolding(statements: readonly FakeOrmStatement[], fragment: string): number
{
    return statements.findIndex((statement) => statement.text.includes(fragment));
}

/** The position of the first COMMIT after the statement at `position`. */
function indexOfCommitAfter(statements: readonly FakeOrmStatement[], position: number): number
{
    return statements.findIndex((statement, candidatePosition) => candidatePosition > position && statement.text === "commit");
}

async function askFor(client: SignedInClient, email: unknown, currentPassword: unknown = PASSWORD): Promise<SentRequest>
{
    return await client.send("POST", "/email-change", { json: { email: email, currentPassword: currentPassword } });
}

async function confirmWith(client: SignedInClient, code: unknown, options?: unknown): Promise<SentRequest>
{
    return await client.send("POST", "/email-change/confirm", { json: options === undefined ? { code: code } : { code: code, options: options } });
}

async function pendingChangeOf(client: SignedInClient): Promise<DescribedPendingChange | null>
{
    const answer = await client.send("GET", "/email-change");

    expect(answer.response.status).toBe(200);

    return (await jsonOf<{ pending: DescribedPendingChange | null }>(answer)).pending;
}

async function whoIs(client: SignedInClient): Promise<{ readonly email: string | null; readonly isAuthenticated: boolean }>
{
    const answer = await jsonOf<{ user: { email: string } | null; isAuthenticated: boolean }>(await client.send("GET", "/whoami"));

    return { email: answer.user === null ? null : answer.user.email, isAuthenticated: answer.isAuthenticated };
}

/** What the call named in `body` threw, through the route that reports it, or `null` when it threw nothing. */
async function thrownBy(client: SignedInClient, body: CallBody): Promise<Readonly<Record<string, unknown>> | null>
{
    return (await jsonOf<{ thrown: Readonly<Record<string, unknown>> | null }>(await client.send("POST", "/calls", { json: body }))).thrown;
}

async function jsonOf<BodyType>(sent: SentRequest): Promise<BodyType>
{
    return await sent.response.json() as BodyType;
}

/** The body an answer carried, as JSON, for a case that compares it whole. */
async function bodyOf(sent: SentRequest): Promise<unknown>
{
    return await jsonOf<unknown>(sent);
}

/** The names of the props the framework handed a mail class that lists them. */
function propsHandedTo(mail: OutgoingMail): readonly string[]
{
    const propsLine = (mail.text ?? "").split("\n").map((line) => line.trim()).find((line) => line.startsWith("PROPS:"));

    if (propsLine === undefined)
    {
        throw new Error("The mail was not sent with a mail class that lists its props.");
    }

    return propsLine.slice("PROPS:".length).split(",");
}

/** An address of exactly `byteCount` bytes, made of labels no longer than a mail server takes. */
function addressOfBytes(byteCount: number): string
{
    return `${"a".repeat(64)}@${"b".repeat(63)}.${"c".repeat(63)}.${"d".repeat(byteCount - 198)}.test`;
}

describe("context.auth.requestEmailChange() — asking for a change", () =>
{
    test("asking with the current password answers `requested`, after exactly one hash verification", async () =>
    {
        const { wiring, client } = await signedInAda();

        answerCodeGiven(wiring);

        const asked = await askFor(client, NEW_EMAIL);

        expect(asked.response.status).toBe(200);
        expect(await bodyOf(asked)).toEqual({ outcome: EmailChangeRequestOutcome.Requested, error: null });
        expect(wiring.hashes.verificationCount).toBe(1);
    });

    test("the change is saved to wait before its code is made: a row holding the trimmed address and no code, committed before the code is given to it", async () =>
    {
        const { wiring, client } = await signedInAda();

        answerCodeGiven(wiring);

        const { statements } = await wiring.database.statementsSentDuring(async () => await askFor(client, "  ada.new@example.test "));
        const savedChange = FakeOrmDatabase.onlyStatementContaining(statements, StatementFragment.savesChange);
        const committedAt = indexOfCommitAfter(statements, statements.indexOf(savedChange));

        expect(savedChange.text).toBe("insert into \"email_verification_codes\" (\"id\", \"user_id\", \"purpose\", \"email\") values ($1, $2, $3, $4)");
        expect(savedChange.parameters.slice(1)).toEqual([ADA_ID, VerificationCodePurpose.ProveNewAddress, NEW_EMAIL]);
        expect(committedAt).toBeGreaterThan(statements.indexOf(savedChange));
        expect(indexOfStatementHolding(statements, StatementFragment.givesWaitingChangeItsCode)).toBeGreaterThan(committedAt);
    });

    test("with auth mail sent inside the call, the code is mailed to the new address before the call answers, and no job is queued", async () =>
    {
        const { wiring, client } = await signedInAda();

        answerCodeGiven(wiring);
        await askFor(client, NEW_EMAIL);

        const codeMail = AuthMailReading.lastSentTo(wiring.mailDriver.sentMails, NEW_EMAIL);

        expect(codeMail.kind).toBe("email-change-code");
        expect(codeMail.code ?? "").toMatch(SHOWN_CODE_PATTERN);
        expect(wiring.mailDriver.sentMails).toHaveLength(1);
        expect(wiring.jobs.pushes).toEqual([]);
    });

    test("the code's email is the app's own mail class, handed the code and its expiry and nothing else, so it names nothing of the account", async () =>
    {
        const { wiring, client } = await signedInAda();

        answerCodeGiven(wiring);
        await askFor(client, NEW_EMAIL);

        const [codeMail] = wiring.mailDriver.sentMails;

        expect(codeMail === undefined ? [] : propsHandedTo(codeMail)).toEqual(["code", "expiresAt"]);
        expect(codeMail?.text ?? "").not.toContain(ADA_EMAIL);
    });

    test("the code works for the verification block's fifteen minutes, as the database's clock computes in the statement that gives the change its code", async () =>
    {
        const { wiring, client } = await signedInAda();

        answerCodeGiven(wiring);

        const { statements } = await wiring.database.statementsSentDuring(async () => await askFor(client, NEW_EMAIL));
        const givingTheCode = FakeOrmDatabase.onlyStatementContaining(statements, StatementFragment.givesWaitingChangeItsCode);
        const codeMail = AuthMailReading.lastSentTo(wiring.mailDriver.sentMails, NEW_EMAIL);

        expect(givingTheCode.parameters[1]).toBe("PT900S");
        expect(codeMail.expiresAtMs).toBe(AuthTestWiring.FROZEN_AT.plus(VERIFICATION_CODE_LIFE).toEpochMilliseconds());
    });

    test("the code is given only to a change that waits for one, and stored only as its hash, never as the code itself", async () =>
    {
        const { wiring, client } = await signedInAda();

        answerCodeGiven(wiring);

        const { statements } = await wiring.database.statementsSentDuring(async () => await askFor(client, NEW_EMAIL));
        const givingTheCode = FakeOrmDatabase.onlyStatementContaining(statements, StatementFragment.givesWaitingChangeItsCode);
        const mailedCode = (AuthMailReading.lastSentTo(wiring.mailDriver.sentMails, NEW_EMAIL).code ?? "").replace("-", "");

        expect(givingTheCode.text).toContain("\"email_verification_codes\".\"code_hash\" is null and \"email_verification_codes\".\"send_failed_at\" is null");
        expect(String(givingTheCode.parameters[0])).toStartWith("$argon2id$");
        expect(givingTheCode.parameters.map(String).some((parameter) => parameter.includes(mailedCode))).toBe(false);
    });

    test("until the code is typed in, nothing about the account changes: no statement writes the user's row or removes their links", async () =>
    {
        const { wiring, client } = await signedInAda();

        answerCodeGiven(wiring);

        const { statements } = await wiring.database.statementsSentDuring(async () => await askFor(client, NEW_EMAIL));
        const writes = FakeOrmDatabase.writeTextsAmong(statements);

        expect(writes.some((statementText) => statementText.startsWith("update \"users\""))).toBe(false);
        expect(writes.some((statementText) => statementText.includes(RESET_LINKS_TABLE) || statementText.includes(MAGIC_LINKS_TABLE))).toBe(false);
    });

    test("a change that was saved dispatches EmailChangeRequestedEvent once, with the user's id, the address the account has and the one asked for, trimmed", async () =>
    {
        const { wiring, client } = await signedInAda();

        answerCodeGiven(wiring);
        await askFor(client, " ada.new@example.test  ");

        const requested = wiring.events.onlyEventOf(EmailChangeRequestedEvent);

        expect([requested.userId, requested.currentEmail, requested.requestedEmail]).toEqual([ADA_ID, ADA_EMAIL, NEW_EMAIL]);
    });

    test("asking for a change dispatches no EmailChangedEvent, since the address has not changed", async () =>
    {
        const { wiring, client } = await signedInAda();

        answerCodeGiven(wiring);
        await askFor(client, NEW_EMAIL);

        expect(wiring.events.eventsOf(EmailChangedEvent)).toEqual([]);
    });

    test.each([
        ["an address of 254 bytes, the longest an address may be", addressOfBytes(254), addressOfBytes(254)],
        ["an address with white space at each end, which is trimmed", "\t ada.new@example.test \n", NEW_EMAIL],
        ["an address in another letter case, kept as it was typed", "Ada.New@Example.TEST", "Ada.New@Example.TEST"],
    ])("%s is asked for", async (_label, typedAddress, savedAddress) =>
    {
        const { wiring, client } = await signedInAda();

        answerCodeGiven(wiring, WAITING_CHANGE_ID, savedAddress);

        const { result, statements } = await wiring.database.statementsSentDuring(async () => await askFor(client, typedAddress));

        expect(await bodyOf(result)).toEqual({ outcome: EmailChangeRequestOutcome.Requested, error: null });
        expect(FakeOrmDatabase.onlyStatementContaining(statements, StatementFragment.savesChange).parameters[3]).toBe(savedAddress);
    });
});

describe("context.auth.requestEmailChange() — what is refused, and in what order", () =>
{
    test("a wrong current password is refused as a failed check of the currentPassword field, after exactly one hash verification", async () =>
    {
        const { wiring, client } = await signedInAda();

        const refused = await askFor(client, NEW_EMAIL, WRONG_PASSWORD);

        expect(refused.response.status).toBe(422);
        expect((await jsonOf<{ errors: unknown }>(refused)).errors).toEqual({ currentPassword: [IncorrectPasswordException.MESSAGE] });
        expect(wiring.hashes.verificationCount).toBe(1);
    });

    test("a wrong current password with an address another account has is answered exactly as a wrong password is, so only the account's owner learns that an address is taken", async () =>
    {
        const { wiring, client } = await signedInAda();

        const wrongPassword = await askFor(client, NEW_EMAIL, WRONG_PASSWORD);
        const { result: wrongPasswordForATakenAddress, statements } = await wiring.database.statementsSentDuring(
            async () => await askFor(client, BOB_EMAIL, WRONG_PASSWORD)
        );

        expect(wrongPasswordForATakenAddress.response.status).toBe(422);
        expect(await wrongPasswordForATakenAddress.response.text()).toBe(await wrongPassword.response.text());
        expect(indexOfStatementHolding(statements, StatementFragment.asksWhetherAddressTaken)).toBe(-1);
    });

    test.each([
        ["in capitals", "ADA@EXAMPLE.TEST"],
        ["in mixed case", "Ada@Example.Test"],
        ["with white space at each end", "  ada@example.test "],
    ])("the account's own address %s is refused as a failed check of the email field before any password is verified", async (_label, ownAddress) =>
    {
        const { wiring, client } = await signedInAda();

        const refused = await askFor(client, ownAddress);

        expect(refused.response.status).toBe(422);
        expect((await jsonOf<{ errors: unknown }>(refused)).errors).toEqual({ email: [EmailUnchangedException.MESSAGE] });
        expect(wiring.hashes.verificationCount).toBe(0);
    });

    test("an address another account has, with the right password, is refused as a failed check of the email field, looked up only once the password has passed", async () =>
    {
        const { wiring, client } = await signedInAda();

        const { result: refused, statements } = await wiring.database.statementsSentDuring(async () => await askFor(client, BOB_EMAIL));

        expect(refused.response.status).toBe(422);
        expect((await jsonOf<{ errors: unknown }>(refused)).errors).toEqual({ email: [EmailTakenException.MESSAGE] });
        expect(wiring.hashes.verificationCount).toBe(1);
        expect(FakeOrmDatabase.onlyStatementContaining(statements, StatementFragment.asksWhetherAddressTaken).parameters).toEqual([BOB_EMAIL, ADA_ID]);
    });

    test("an address a retired user holds is taken too: the check reads retired rows, and the request is refused", async () =>
    {
        const { wiring, client } = await signedInAda({
            wiringOptions: { usersTable: TestUsersTable.withSoftDeletes },
            ada: { deletedAt: null },
            otherUsers: [{ id: 3, email: "retired@example.test", firstName: "Retired", deletedAt: AuthTestWiring.FROZEN_AT }],
        });

        const { result: refused, statements } = await wiring.database.statementsSentDuring(async () => await askFor(client, "retired@example.test"));
        const takenCheck = FakeOrmDatabase.onlyStatementContaining(statements, StatementFragment.asksWhetherAddressTaken);

        expect((await jsonOf<{ errors: unknown }>(refused)).errors).toEqual({ email: [EmailTakenException.MESSAGE] });
        expect(takenCheck.text).not.toContain("\"deleted_at\" is null");
    });

    test.each([
        ["text that is not an address", "not an address"],
        ["an empty string", ""],
        ["an address of 255 bytes, one over the longest", addressOfBytes(255)],
        ["an address with a non-ASCII character", "ad\u00e4.new@example.test"],
        ["an address with a control character", "ada.new\u0007@example.test"],
        ["an address with a lone surrogate", "ada.new\uD800@example.test"],
        ["a number", 42],
        ["null", null],
        ["an array holding an address", [NEW_EMAIL]],
    ])("%s throws UnusableEmailAddressError, which does not repeat what it was given, before any password is verified or anything is written", async (_label, unusableAddress) =>
    {
        const { wiring, client } = await signedInAda();

        const { result: thrown, statements } = await wiring.database.statementsSentDuring(
            async () => await thrownBy(client, { call: "request", input: { email: unusableAddress as string, currentPassword: PASSWORD } })
        );

        expect(thrown?.["name"]).toBe("UnusableEmailAddressError");
        expect(String(thrown?.["message"])).toContain("context.auth.requestEmailChange()");

        if (typeof unusableAddress === "string" && unusableAddress !== "")
        {
            expect(String(thrown?.["message"])).not.toContain(unusableAddress);
        }

        expect(wiring.hashes.verificationCount).toBe(0);
        expect(FakeOrmDatabase.writeTextsAmong(statements)).toEqual([]);
    });

    test("a visitor whose request reaches the call with text that is not an address is answered a 500 that names nothing of the server", async () =>
    {
        const { client } = await signedInAda();

        const refused = await askFor(client, "not an address");
        const body = await refused.response.text();

        expect(refused.response.status).toBe(500);
        expect(JSON.parse(body)).toEqual(SERVER_ERROR_BODY);
        expect(body).not.toContain("ASCII");
        expect(body).not.toContain("requestEmailChange");
    });

    test("an account with no password is answered as a wrong current password is, after the one hash verification a wrong password costs", async () =>
    {
        const { wiring, client } = await signedInAda({ ada: { passwordHash: null } });

        const refused = await askFor(client, NEW_EMAIL);

        expect(refused.response.status).toBe(422);
        expect((await jsonOf<{ errors: unknown }>(refused)).errors).toEqual({ currentPassword: [IncorrectPasswordException.MESSAGE] });
        expect(wiring.hashes.verificationCount).toBe(1);
    });

    test("none of the refused requests writes a change, changes the user, sends a mail or dispatches an event", async () =>
    {
        const { wiring, client } = await signedInAda();

        const { statements } = await wiring.database.statementsSentDuring(async () =>
        {
            await askFor(client, NEW_EMAIL, WRONG_PASSWORD);
            await askFor(client, BOB_EMAIL, WRONG_PASSWORD);
            await askFor(client, "ADA@example.test");
            await askFor(client, BOB_EMAIL);
            await askFor(client, "not an address");
        });

        expect(FakeOrmDatabase.writeTextsAmong(statements)).toEqual([]);
        expect(wiring.mailDriver.sentMails).toEqual([]);
        expect(wiring.events.eventsOf(EmailChangeRequestedEvent)).toEqual([]);
    });

    test.each([
        ["request", "emailChangeCode"],
        ["request", "emailChangeNotice"],
        ["resend", "emailChangeCode"],
        ["resend", "emailChangeNotice"],
    ] as const)("the %s call with no mail class named for %s throws AuthMailNotConfiguredError naming that key, before anything is read or a password verified", async (call, missingKey) =>
    {
        const { wiring, client } = await signedInAda({ wiringOptions: { mailClasses: AuthTestWiring.mailClassesWithout(missingKey) } });

        const { result: thrown, statements } = await wiring.database.statementsSentDuring(
            async () => await thrownBy(client, { call: call, input: { email: NEW_EMAIL, currentPassword: PASSWORD } })
        );

        expect(thrown?.["name"]).toBe("AuthMailNotConfiguredError");
        expect(thrown?.["declarationKey"]).toBe(missingKey);
        expect(wiring.hashes.verificationCount).toBe(0);
        expect(statements.filter((statement) => statement.text.includes(CODES_TABLE) || statement.text.includes(StatementFragment.locksUserRow))).toEqual([]);
    });

    test("a user removed between the request's checks and the lock on their row is answered with a 404, and no change is saved", async () =>
    {
        const { wiring, client } = await signedInAda();

        wiring.database.answerNoRowsToNextStatementContaining(StatementFragment.locksUserRow);

        const { result: refused, statements } = await wiring.database.statementsSentDuring(async () => await askFor(client, NEW_EMAIL));

        expect(refused.response.status).toBe(404);
        expect(indexOfStatementHolding(statements, StatementFragment.savesChange)).toBe(-1);
        expect(wiring.events.eventsOf(EmailChangeRequestedEvent)).toEqual([]);
        expect(wiring.mailDriver.sentMails).toEqual([]);
    });
});

describe("The calls for a visitor who is not signed in", () =>
{
    test.each([
        ["requestEmailChange()", "POST", "/email-change", { email: NEW_EMAIL, currentPassword: PASSWORD }],
        ["confirmEmailChange()", "POST", "/email-change/confirm", { code: SHOWN_CODE }],
        ["pendingEmailChange()", "GET", "/email-change", undefined],
        ["resendEmailChangeCode()", "POST", "/email-change/resend", undefined],
        ["cancelEmailChange()", "POST", "/email-change/cancel", undefined],
    ])("%s is answered with a 401 by the call itself, on a route with no guard of its own, and reads nothing of the codes", async (_call, method, path, json) =>
    {
        const { wiring } = await signedInAda();
        const guest = wiring.client();

        const { result: refused, statements } = await wiring.database.statementsSentDuring(
            async () => await guest.send(method, path, json === undefined ? {} : { json: json })
        );

        expect(refused.response.status).toBe(401);
        expect(await bodyOf(refused)).toEqual({ code: "unauthorised", message: "401 Unauthorized" });
        expect(statements.filter((statement) => statement.text.includes(CODES_TABLE))).toEqual([]);
    });
});

describe("The calls while signed in as another user", () =>
{
    /** Ada signed in as Bob, with a change of Bob's waiting with `BOB_CODE` and one of Ada's own waiting with `CODE`. */
    async function adaSignedInAsBob(): Promise<{ readonly wiring: AuthTestWiring; readonly client: SignedInClient }>
    {
        const { wiring, client } = await signedInAda({ wiringOptions: { mailClasses: MAIL_CLASSES, allowImpersonationWhen: () => true } });

        holdCodeRow(wiring, { id: RENEWED_CHANGE_ID, userId: BOB_ID, email: BOB_NEW_EMAIL, codeHash: fixtureHashes.bobCode });
        holdCodeRow(wiring);

        const impersonating = await client.send("POST", "/impersonate", { json: { userId: BOB_ID } });

        expect(impersonating.response.status).toBe(204);

        return { wiring: wiring, client: client };
    }

    test("pendingEmailChange() is a read, so it answers, with the waiting change of the user signed in as, never the impersonator's own", async () =>
    {
        const { wiring, client } = await adaSignedInAsBob();

        answerCodeUsability(wiring, true);

        const { result: pendingChange, statements } = await wiring.database.statementsSentDuring(async () => await pendingChangeOf(client));

        expect(pendingChange?.email).toBe(BOB_NEW_EMAIL);
        expect(FakeOrmDatabase.onlyStatementContaining(statements, StatementFragment.readsWaitingChange).parameters[1]).toBe(BOB_ID);
    });

    test.each([
        ["asking for a change", "/email-change", { email: "taken-over@example.test", currentPassword: PASSWORD }],
        ["confirming with the right code", "/email-change/confirm", { code: BOB_CODE }],
        ["sending a new code", "/email-change/resend", {}],
        ["cancelling", "/email-change/cancel", {}],
    ])("%s throws ImpersonationActiveException, a 403 of its own, on a route that allows writes", async (_label, path, json) =>
    {
        const { client } = await adaSignedInAsBob();

        const refused = await client.send("POST", path, { json: json });

        expect(refused.response.status).toBe(403);
        expect((await jsonOf<{ code: string }>(refused)).code).toBe("impersonating");
    });

    test("the refused calls change neither user and leave the waiting change with its code and its tries: nothing is written, verified or sent", async () =>
    {
        const { wiring, client } = await adaSignedInAsBob();

        wiring.hashes.resetCounts();

        const { statements } = await wiring.database.statementsSentDuring(async () =>
        {
            await client.send("POST", "/email-change", { json: { email: "taken-over@example.test", currentPassword: PASSWORD } });
            await client.send("POST", "/email-change/confirm", { json: { code: BOB_CODE } });
            await client.send("POST", "/email-change/resend");
            await client.send("POST", "/email-change/cancel");
        });

        expect(FakeOrmDatabase.writeTextsAmong(statements)).toEqual([]);
        expect(wiring.hashes.verificationCount).toBe(0);
        expect(wiring.mailDriver.sentMails).toEqual([]);
        expect(wiring.events.eventsOf(EmailChangedEvent)).toEqual([]);
    });
});

describe("context.auth.pendingEmailChange() — reading the change that waits", () =>
{
    test("before any change is asked for it answers null", async () =>
    {
        const { client } = await signedInAda();

        expect(await pendingChangeOf(client)).toBeNull();
    });

    test("a change whose code is still being made reads as `being-sent`, with the address and no code's expiry", async () =>
    {
        const { wiring, client } = await signedInAda();

        holdCodeRow(wiring, { codeHash: null, expiresAt: null });
        answerCodeUsability(wiring, false);

        const pendingChange = await pendingChangeOf(client);

        expect(pendingChange?.email).toBe(NEW_EMAIL);
        expect(pendingChange?.codeState).toBe(PendingEmailChangeCodeState.BeingSent);
        expect(pendingChange?.codeExpiresAtMs).toBeNull();
    });

    test("a change whose code works reads as `usable`, with the code's own expiry, and is dropped two days after its code was asked for", async () =>
    {
        const { wiring, client } = await signedInAda();
        const askedForAt = AuthTestWiring.FROZEN_AT.minus(Duration.ofMinutes(3));

        holdCodeRow(wiring, { createdAt: askedForAt, expiresAt: askedForAt.plus(VERIFICATION_CODE_LIFE) });
        answerCodeUsability(wiring, true);

        expect(await pendingChangeOf(client)).toEqual({
            email: NEW_EMAIL,
            codeState: PendingEmailChangeCodeState.Usable,
            codeAskedForAtMs: askedForAt.toEpochMilliseconds(),
            codeExpiresAtMs: askedForAt.plus(VERIFICATION_CODE_LIFE).toEpochMilliseconds(),
            expiresAtMs: askedForAt.toEpochMilliseconds() + TWO_DAYS_MS,
            keys: ["codeAskedForAt", "codeExpiresAt", "codeState", "email", "expiresAt"],
        });
    });

    test("a change whose code has run out or used up its tries reads as `no-longer-usable`, still waiting, with the code's expiry kept", async () =>
    {
        const { wiring, client } = await signedInAda();
        const expiredAt = AuthTestWiring.FROZEN_AT.minus(Duration.ofMinutes(5));

        holdCodeRow(wiring, { createdAt: expiredAt.minus(VERIFICATION_CODE_LIFE), expiresAt: expiredAt, failedAttempts: 5 });
        answerCodeUsability(wiring, false);

        const pendingChange = await pendingChangeOf(client);

        expect(pendingChange?.email).toBe(NEW_EMAIL);
        expect(pendingChange?.codeState).toBe(PendingEmailChangeCodeState.NoLongerUsable);
        expect(pendingChange?.codeExpiresAtMs).toBe(expiredAt.toEpochMilliseconds());
    });

    test("a change whose code could not be sent reads as `send-failed`, with the address it is to and no code's expiry, so a page can say what happened", async () =>
    {
        const { wiring, client } = await signedInAda();

        holdCodeRow(wiring, { codeHash: null, expiresAt: null, sendFailedAt: AuthTestWiring.FROZEN_AT });
        answerCodeUsability(wiring, false);

        const pendingChange = await pendingChangeOf(client);

        expect(pendingChange?.email).toBe(NEW_EMAIL);
        expect(pendingChange?.codeState).toBe(PendingEmailChangeCodeState.SendFailed);
        expect(pendingChange?.codeExpiresAtMs).toBeNull();
    });

    test("what a cancelled change leaves, a row with no address, reads as no change waiting", async () =>
    {
        const { wiring, client } = await signedInAda();

        holdCodeRow(wiring, { purpose: VerificationCodePurpose.CancelledAddressChange, email: null, codeHash: null, expiresAt: null });
        answerCodeUsability(wiring, false);

        expect(await pendingChangeOf(client)).toBeNull();
    });

    test("the read finds only the user's own change of address that holds an address and is younger than two days, and judges its code against five tries by the database's clock", async () =>
    {
        const { wiring, client } = await signedInAda();

        const { statements } = await wiring.database.statementsSentDuring(async () => await pendingChangeOf(client));
        const read = FakeOrmDatabase.onlyStatementContaining(statements, StatementFragment.readsWaitingChange);

        expect(read.text).toContain(
            "\"email_verification_codes\".\"expires_at\" is not null and \"email_verification_codes\".\"expires_at\" > now() " +
            "and \"email_verification_codes\".\"failed_attempts\" < $1 as \"c5\""
        );
        expect(read.text).toContain(
            "where \"email_verification_codes\".\"user_id\" = $2 and \"email_verification_codes\".\"purpose\" = $3 " +
            "and \"email_verification_codes\".\"email\" is not null and \"email_verification_codes\".\"created_at\" > (now() - $4::interval)"
        );
        expect(read.parameters).toEqual([5, ADA_ID, VerificationCodePurpose.ProveNewAddress, "PT172800S", 1]);
    });
});

describe("context.auth.confirmEmailChange() — a code that does not pass", () =>
{
    test.each([
        ["text that is not a code", "not a code"],
        ["an empty string", ""],
        ["one character short", "K7QM-4XT"],
        ["one character over", "K7QM-4XTPP"],
        ["a look-alike character the alphabet leaves out", "K7QM-4XT0"],
        ["a control character in place of the hyphen", "K7QM\u00074XTP"],
        ["a number", 27_354_729],
        ["null", null],
    ])("%s is refused as a failed check of the code field, saying to try again, and uses up no try", async (_label, typed) =>
    {
        const { wiring, client } = await signedInAda();

        holdCodeRow(wiring);

        const { result: refused, statements } = await wiring.database.statementsSentDuring(async () => await confirmWith(client, typed));

        expect(refused.response.status).toBe(422);
        expect((await jsonOf<{ errors: unknown }>(refused)).errors).toEqual({ code: [InvalidVerificationCodeException.WRONG_CODE_MESSAGE] });
        expect(indexOfStatementHolding(statements, StatementFragment.checksTypedCode)).toBe(-1);
        expect(FakeOrmDatabase.writeTextsAmong(statements)).toEqual([]);
        expect(wiring.hashes.verificationCount).toBe(0);
    });

    test("a wrong code is refused the same way, one try is counted on that code's row, and the account is as it was", async () =>
    {
        const { wiring, client } = await signedInAda();

        holdCodeRow(wiring);
        answerWrongTryCounted(wiring, 1);

        const { result: refused, statements } = await wiring.database.statementsSentDuring(async () => await confirmWith(client, WRONG_CODE));
        const countedTry = FakeOrmDatabase.onlyStatementContaining(statements, StatementFragment.countsWrongTry);

        expect((await jsonOf<{ errors: unknown }>(refused)).errors).toEqual({ code: [InvalidVerificationCodeException.WRONG_CODE_MESSAGE] });
        expect(countedTry.text).toContain("where \"email_verification_codes\".\"id\" = $1 returning");
        expect(countedTry.parameters).toEqual([WAITING_CHANGE_ID]);
        expect(FakeOrmDatabase.writeTextsAmong(statements)).toEqual([countedTry.text]);
    });

    test("five wrong codes: the first four say to try again, and the fifth says a new code is needed", async () =>
    {
        const { wiring, client } = await signedInAda();
        const messages: string[] = [];

        holdCodeRow(wiring);

        for (let failedAttempts = 1; failedAttempts <= 5; failedAttempts += 1)
        {
            answerWrongTryCounted(wiring, failedAttempts);
            messages.push(...(await jsonOf<{ errors: { code: string[] } }>(await confirmWith(client, WRONG_CODE))).errors.code);
        }

        expect(messages).toEqual([
            ...Array.from({ length: 4 }, () => InvalidVerificationCodeException.WRONG_CODE_MESSAGE),
            InvalidVerificationCodeException.NEW_CODE_NEEDED_MESSAGE,
        ]);
    });

    test("the wrong try that reaches the limit keeps the row, so the change still waits and its row still holds the gap", async () =>
    {
        const { wiring, client } = await signedInAda();

        holdCodeRow(wiring, { failedAttempts: 4 });
        answerWrongTryCounted(wiring, 5);

        const { statements } = await wiring.database.statementsSentDuring(async () => await confirmWith(client, WRONG_CODE));

        expect(statements.filter((statement) => statement.text.startsWith(`delete from "${CODES_TABLE}"`))).toEqual([]);
    });

    test.each([
        ["has run out by the database's clock", "\"email_verification_codes\".\"expires_at\" > now()"],
        ["has had its last wrong try", "\"email_verification_codes\".\"failed_attempts\" < $3"],
        ["belongs to a change kept past its two days", "\"email_verification_codes\".\"created_at\" > (now() - $4::interval)"],
        ["belongs to a cancelled change, which holds no address", "\"email_verification_codes\".\"purpose\" = $2 and \"email_verification_codes\".\"email\" is not null"],
        ["was sent to verify the address the account has, not to prove a new one", "\"email_verification_codes\".\"purpose\" = $2"],
        ["was never made, or whose email could not be sent", "\"email_verification_codes\".\"code_hash\" is not null"],
    ])("a code that %s is passed over by the check, so even the right code is refused, saying a new code is needed, and the account is as it was", async (_label, condition) =>
    {
        const { wiring, client } = await signedInAda();

        holdCodeRow(wiring);
        wiring.database.answerNoRowsToNextStatementContaining(StatementFragment.checksTypedCode);

        const { result: refused, statements } = await wiring.database.statementsSentDuring(async () => await confirmWith(client, SHOWN_CODE));
        const check = FakeOrmDatabase.onlyStatementContaining(statements, StatementFragment.checksTypedCode);

        expect((await jsonOf<{ errors: unknown }>(refused)).errors).toEqual({ code: [InvalidVerificationCodeException.NEW_CODE_NEEDED_MESSAGE] });
        expect(check.text).toContain(condition);
        expect(check.parameters).toEqual([ADA_ID, VerificationCodePurpose.ProveNewAddress, 5, "PT172800S", 1]);
        expect(FakeOrmDatabase.writeTextsAmong(statements)).toEqual([]);
    });

    test("another user's code typed in confirms nothing: the check reads only the user's own change, and the other user's change uses up no try", async () =>
    {
        const { wiring, client } = await signedInAda();

        holdCodeRow(wiring, { userId: BOB_ID, email: BOB_NEW_EMAIL, codeHash: fixtureHashes.bobCode });

        const { result: refused, statements } = await wiring.database.statementsSentDuring(async () => await confirmWith(client, BOB_CODE));

        expect((await jsonOf<{ errors: unknown }>(refused)).errors).toEqual({ code: [InvalidVerificationCodeException.NEW_CODE_NEEDED_MESSAGE] });
        expect(FakeOrmDatabase.onlyStatementContaining(statements, StatementFragment.checksTypedCode).parameters[0]).toBe(ADA_ID);
        expect(FakeOrmDatabase.writeTextsAmong(statements)).toEqual([]);
    });
});

describe("context.auth.confirmEmailChange() — the code typed in", () =>
{
    test.each([
        ["as the email shows it", SHOWN_CODE],
        ["in lower case", "k7qm-4xtp"],
        ["without its hyphen", CODE],
        ["in lower case with a space for its hyphen", "k7qm 4xtp"],
        ["with spaces around it and around its hyphen", "  K7QM - 4XTP "],
    ])("the code typed in %s changes the address to the one the change waited for", async (_label, typed) =>
    {
        const { wiring, client } = await signedInAda();

        holdCodeRow(wiring);
        answerAddressWritten(wiring, adaAfterConfirmedChange());

        const { result: confirmed, statements } = await wiring.database.statementsSentDuring(async () => await confirmWith(client, typed));

        expect(confirmed.response.status).toBe(200);
        expect(FakeOrmDatabase.onlyStatementContaining(statements, AuthStatementAnswers.ADDRESS_WRITE).parameters[0]).toBe(NEW_EMAIL);
    });

    test("the user is answered as their row is once the change stands, read after its COMMIT, and is context.user from then on", async () =>
    {
        const { wiring, client } = await signedInAda();

        holdCodeRow(wiring);
        answerAddressWritten(wiring, adaAfterConfirmedChange());

        const { result: confirmed, statements } = await wiring.database.statementsSentDuring(async () => await confirmWith(client, SHOWN_CODE));
        const committedAt = indexOfCommitAfter(statements, indexOfStatementHolding(statements, AuthStatementAnswers.ADDRESS_WRITE));

        expect(await bodyOf(confirmed)).toEqual({
            user: { email: NEW_EMAIL, emailVerifiedAtMs: AuthTestWiring.FROZEN_AT.toEpochMilliseconds() },
            isContextUser: true,
        });
        expect(statements.slice(committedAt).some((statement) => statement.text.includes(StatementFragment.readsUserById))).toBe(true);
    });

    test("the address, its verified state and a new sessions-invalidated stamp are written in one statement, which leaves the password as it was", async () =>
    {
        const { wiring, client } = await signedInAda();

        holdCodeRow(wiring);
        answerAddressWritten(wiring, adaAfterConfirmedChange());

        const { statements } = await wiring.database.statementsSentDuring(async () => await confirmWith(client, SHOWN_CODE));
        const usersWrites = FakeOrmDatabase.writeTextsAmong(statements).filter((statementText) => statementText.startsWith("update \"users\""));
        const addressWrite = FakeOrmDatabase.onlyStatementContaining(statements, AuthStatementAnswers.ADDRESS_WRITE);

        expect(usersWrites).toEqual([addressWrite.text]);
        expect(addressWrite.text).toBe(
            "update \"users\" set \"email\" = $1, \"email_verified_at\" = $2, \"sessions_invalidated_stamp\" = gen_random_uuid()::text, " +
            "\"updated_at\" = $3 where \"users\".\"id\" = $4 returning \"users\".\"sessions_invalidated_stamp\" as \"c0\""
        );
        expect(addressWrite.parameters).toEqual([NEW_EMAIL, AuthTestWiring.FROZEN_AT, AuthTestWiring.FROZEN_AT, ADA_ID]);
    });

    test("the user's reset links, magic links and codes are deleted in the transaction that writes the address, so a link mailed to the old address no longer works", async () =>
    {
        const { wiring, client } = await signedInAda();

        holdCodeRow(wiring);
        answerAddressWritten(wiring, adaAfterConfirmedChange());

        const { statements } = await wiring.database.statementsSentDuring(async () => await confirmWith(client, SHOWN_CODE));
        const writtenAt = indexOfStatementHolding(statements, AuthStatementAnswers.ADDRESS_WRITE);
        const deletes = statements.slice(writtenAt, indexOfCommitAfter(statements, writtenAt)).filter((statement) => statement.text.startsWith("delete from"));

        expect(deletes.map((statement) => [statement.text, statement.parameters])).toEqual([
            [`delete from "${RESET_LINKS_TABLE}" where "${RESET_LINKS_TABLE}"."user_id" = $1`, [ADA_ID]],
            [`delete from "${MAGIC_LINKS_TABLE}" where "${MAGIC_LINKS_TABLE}"."user_id" = $1`, [ADA_ID]],
            [`delete from "${CODES_TABLE}" where "${CODES_TABLE}"."user_id" = $1`, [ADA_ID]],
        ]);
    });
});

describe("context.auth.confirmEmailChange() — what follows a change", () =>
{
    /** Ada signed in twice, with a change waiting with `CODE`; the first client confirms. */
    async function adaOnTwoSessions(setUp: EmailChangeSetUp = {}): Promise<{
        readonly wiring: AuthTestWiring;
        readonly client: SignedInClient;
        readonly elsewhere: SignedInClient;
    }>
    {
        const { wiring, client } = await signedInAda(setUp);
        const elsewhere = await signedInAs(wiring, ADA_ID);

        holdCodeRow(wiring);

        return { wiring: wiring, client: client, elsewhere: elsewhere };
    }

    test("the session that confirmed goes on under a new id, holding the stamp the change wrote, and the id it had before names no stored session", async () =>
    {
        const { wiring, client } = await adaOnTwoSessions();
        const tokenHashesBefore = new Set(wiring.sessionStore.storedRecords().map((record) => record.tokenHash));

        answerAddressWritten(wiring, adaAfterConfirmedChange());
        await confirmWith(client, SHOWN_CODE);

        const confirmingSession = wiring.sessionStore.storedRecords().filter((record) => String(record.userId) === String(ADA_ID));

        expect(confirmingSession.map((record) => record.values[SessionFrameworkKeys.AUTH_SESSIONS_INVALIDATED_STAMP])).toEqual([NEW_STAMP]);
        expect(confirmingSession.some((record) => tokenHashesBefore.has(record.tokenHash))).toBe(false);
    });

    test("at its next request the session that confirmed is the user with the new address", async () =>
    {
        const { wiring, client } = await adaOnTwoSessions();

        answerAddressWritten(wiring, adaAfterConfirmedChange());
        await confirmWith(client, SHOWN_CODE);
        answerNextUserRead(wiring, adaAfterConfirmedChange());

        expect(await whoIs(client)).toEqual({ email: NEW_EMAIL, isAuthenticated: true });
    });

    test("the user's other session is revoked by the change itself, its row deleted before it makes another request, and is a guest at its next request", async () =>
    {
        const { wiring, client, elsewhere } = await adaOnTwoSessions();

        answerAddressWritten(wiring, adaAfterConfirmedChange());
        await confirmWith(client, SHOWN_CODE);

        // Counted before the other session makes a request: the loader
        // would end it by its stamp whether or not the change revoked it.
        expect(wiring.storedSessionCountOf(ADA_ID)).toBe(1);
        expect(await whoIs(elsewhere)).toEqual({ email: null, isAuthenticated: false });
    });

    test("a notice is sent to the address the account had, as the app's own mail class, with the new address and the time of the change and nothing else, inside the call", async () =>
    {
        const { wiring, client } = await adaOnTwoSessions();

        answerAddressWritten(wiring, adaAfterConfirmedChange());
        await confirmWith(client, SHOWN_CODE);

        const [notice] = wiring.mailDriver.sentMails;
        const readNotice = AuthMailReading.lastSentTo(wiring.mailDriver.sentMails, ADA_EMAIL);

        expect(wiring.mailDriver.sentMails).toHaveLength(1);
        expect([readNotice.kind, readNotice.newEmail]).toEqual(["email-change-notice", NEW_EMAIL]);
        expect(notice?.text ?? "").toContain(`CHANGED-AT-MS:${String(AuthTestWiring.FROZEN_AT.toEpochMilliseconds())}`);
        expect(notice === undefined ? [] : propsHandedTo(notice)).toEqual(["changedAt", "newEmail"]);
        expect(wiring.jobs.pushes).toEqual([]);
    });

    test("EmailChangedEvent is dispatched once, outside any transaction, with the user's id, both addresses, `confirmed`, and that a notice goes to the old address", async () =>
    {
        const { wiring, client } = await adaOnTwoSessions();

        answerAddressWritten(wiring, adaAfterConfirmedChange());
        await confirmWith(client, SHOWN_CODE);

        const changed = wiring.events.onlyEventOf(EmailChangedEvent);
        const delivery = wiring.events.recorder.deliveries().find((recorded) => recorded.event === changed);

        expect([changed.userId, changed.previousEmail, changed.newEmail, changed.reason, changed.notifiesPreviousAddress])
            .toEqual([ADA_ID, ADA_EMAIL, NEW_EMAIL, "confirmed", true]);
        expect(delivery?.insideOpenTransaction).toBe(false);
    });

    test("after a change stands, the other sessions are revoked first, then the event is dispatched, then the notice is handed over", async () =>
    {
        const observedAtTheEvent: { readonly sessions: number; readonly mails: number }[] = [];
        const caseWiring: { current: AuthTestWiring | null } = { current: null };
        const { wiring, client } = await adaOnTwoSessions({
            wiringOptions: {
                mailClasses: MAIL_CLASSES,
                registerListeners: (events) =>
                {
                    events.listen(EmailChangedEvent, () =>
                    {
                        if (caseWiring.current !== null)
                        {
                            observedAtTheEvent.push({
                                sessions: caseWiring.current.storedSessionCountOf(ADA_ID),
                                mails: caseWiring.current.mailDriver.sentMails.length,
                            });
                        }
                    });
                },
            },
        });

        caseWiring.current = wiring;
        answerAddressWritten(wiring, adaAfterConfirmedChange());
        await confirmWith(client, SHOWN_CODE);

        expect(observedAtTheEvent).toEqual([{ sessions: 1, mails: 0 }]);
        expect(wiring.mailDriver.sentMails).toHaveLength(1);
        expect(wiring.events.namesHeard().filter((name) => name === "SessionsRevokedEvent" || name === "EmailChangedEvent"))
            .toEqual(["SessionsRevokedEvent", "EmailChangedEvent"]);
    });

    test("an account whose address was never verified changes it, which verifies the new one, and no notice goes to the address nobody proved", async () =>
    {
        const { wiring, client } = await adaOnTwoSessions({ ada: { emailVerifiedAt: null } });

        answerAddressWritten(wiring, adaAfterConfirmedChange());

        const { result: confirmed, statements } = await wiring.database.statementsSentDuring(async () => await confirmWith(client, SHOWN_CODE));

        expect(confirmed.response.status).toBe(200);
        expect(FakeOrmDatabase.onlyStatementContaining(statements, AuthStatementAnswers.ADDRESS_WRITE).parameters[1]).toEqual(AuthTestWiring.FROZEN_AT);
        expect(wiring.mailDriver.sentMails).toEqual([]);
    });

    test("the event for a change of a never-verified address says no notice goes to the old address", async () =>
    {
        const { wiring, client } = await adaOnTwoSessions({ ada: { emailVerifiedAt: null } });

        answerAddressWritten(wiring, adaAfterConfirmedChange());
        await confirmWith(client, SHOWN_CODE);

        const changed = wiring.events.onlyEventOf(EmailChangedEvent);

        expect([changed.reason, changed.notifiesPreviousAddress]).toEqual(["confirmed", false]);
    });

    test("{ invalidateOtherSessions: false } leaves the stamp as it was and the other session alone, which goes on as the user with the new address", async () =>
    {
        const { wiring, client, elsewhere } = await adaOnTwoSessions();
        const adaWithTheStampKept = { ...adaAfterConfirmedChange(), sessionsInvalidatedStamp: TestUsersTable.STORED_STAMP };

        answerAddressWritten(wiring, adaWithTheStampKept);

        const { result: confirmed, statements } = await wiring.database.statementsSentDuring(
            async () => await confirmWith(client, SHOWN_CODE, { invalidateOtherSessions: false })
        );

        expect(confirmed.response.status).toBe(200);
        expect(FakeOrmDatabase.onlyStatementContaining(statements, AuthStatementAnswers.ADDRESS_WRITE).text).not.toContain("\"sessions_invalidated_stamp\" =");
        expect(wiring.storedSessionCountOf(ADA_ID)).toBe(2);

        answerNextUserRead(wiring, adaWithTheStampKept);

        expect(await whoIs(elsewhere)).toEqual({ email: NEW_EMAIL, isAuthenticated: true });
    });
});

describe("context.auth.confirmEmailChange() — the session's lock", () =>
{
    test("the lock is taken before the code is checked and held until the session is saved, so no request of the same session saves over the change", async () =>
    {
        const { wiring, client } = await signedInAda();
        const adasSession = wiring.sessionStore.storedRecords().find((record) => String(record.userId) === String(ADA_ID));
        const lockOwnerAtTheCheck: (string | null)[] = [];

        holdCodeRow(wiring);
        answerAddressWritten(wiring, adaAfterConfirmedChange());
        wiring.database.whileAnsweringNextStatementContaining(StatementFragment.checksTypedCode, () =>
        {
            lockOwnerAtTheCheck.push(wiring.sessionStore.storedLease(adasSession?.id ?? "")?.lockOwner ?? null);
        });

        const confirmed = await confirmWith(client, SHOWN_CODE);

        expect(confirmed.response.status).toBe(200);
        expect(lockOwnerAtTheCheck).toHaveLength(1);
        expect(lockOwnerAtTheCheck[0]).not.toBeNull();
        expect(wiring.sessionStore.storedLease(adasSession?.id ?? "")?.lockOwner ?? null).toBeNull();
    });

    test("two confirmations at once on one session: the second waits for the lock and is answered 503 with no code checked, and the address changes once", async () =>
    {
        const { wiring, client } = await signedInAda({
            wiringOptions: { mailClasses: MAIL_CLASSES, sessions: { session: { lock: { wait: Duration.ofMilliseconds(0) } } } },
        });

        holdCodeRow(wiring);
        answerAddressWritten(wiring, adaAfterConfirmedChange());

        const firstCheck = wiring.database.holdNextStatementContaining(StatementFragment.checksTypedCode);
        const first = confirmWith(client, SHOWN_CODE);

        await firstCheck.reached;

        const second = await confirmWith(client, SHOWN_CODE);

        firstCheck.release();

        const settled = await Promise.allSettled([first]);

        expect(second.response.status).toBe(503);
        expect(settled[0]?.status === "fulfilled" ? settled[0].value.response.status : null).toBe(200);
        expect(wiring.database.writeStatements().filter((statementText) => statementText.startsWith(AuthStatementAnswers.ADDRESS_WRITE))).toHaveLength(1);
        expect(wiring.events.eventsOf(EmailChangedEvent)).toHaveLength(1);
        expect(wiring.hashes.verificationCount).toBe(1);
    });
});

describe("context.auth.confirmEmailChange() — an option it cannot use, and failures after a change", () =>
{
    test.each([
        ["text", "no"],
        ["the text of true", "true"],
        ["a number", 1],
        ["null", null],
        ["an object", {}],
    ])("an invalidateOtherSessions option that is %s throws InvalidAuthOptionError naming it, before any code is checked", async (_label, optionValue) =>
    {
        const { wiring, client } = await signedInAda();

        holdCodeRow(wiring);

        const { result: thrown, statements } = await wiring.database.statementsSentDuring(
            async () => await thrownBy(client, { call: "confirm", code: SHOWN_CODE, options: { invalidateOtherSessions: optionValue as boolean } })
        );

        expect(thrown?.["name"]).toBe("InvalidAuthOptionError");
        expect(thrown?.["optionName"]).toBe("invalidateOtherSessions");
        expect(indexOfStatementHolding(statements, StatementFragment.checksTypedCode)).toBe(-1);
        expect(FakeOrmDatabase.writeTextsAmong(statements)).toEqual([]);
    });

    test("a visitor whose confirmation carries an option the call cannot use is answered a 500 that names nothing of the server, with nothing changed", async () =>
    {
        const { wiring, client } = await signedInAda();

        holdCodeRow(wiring);

        const { result: refused, statements } = await wiring.database.statementsSentDuring(
            async () => await confirmWith(client, SHOWN_CODE, { invalidateOtherSessions: "no" })
        );
        const body = await refused.response.text();

        expect(refused.response.status).toBe(500);
        expect(JSON.parse(body)).toEqual(SERVER_ERROR_BODY);
        expect(body).not.toContain("invalidateOtherSessions");
        expect(FakeOrmDatabase.writeTextsAmong(statements)).toEqual([]);
    });

    test("a confirmation whose revocation fails throws the failure, as a 500 that names nothing of the server, after the event went out and the notice was handed over", async () =>
    {
        const { wiring, client } = await signedInAda();

        await signedInAs(wiring, ADA_ID);
        holdCodeRow(wiring);
        answerAddressWritten(wiring, adaAfterConfirmedChange());
        wiring.sessionStore.failNext("deleteForUser", new Error("the session store refused the delete on purpose"));

        const confirmed = await confirmWith(client, SHOWN_CODE);
        const body = await confirmed.response.text();

        expect(confirmed.response.status).toBe(500);
        expect(JSON.parse(body)).toEqual(SERVER_ERROR_BODY);
        expect(wiring.events.eventsOf(EmailChangedEvent)).toHaveLength(1);
        expect(AuthMailReading.lastSentTo(wiring.mailDriver.sentMails, ADA_EMAIL).kind).toBe("email-change-notice");
    });

    test("a confirmation whose revocation fails leaves the address changed, and logs what becomes of the sessions and streams it missed", async () =>
    {
        const { wiring, client } = await signedInAda();

        await signedInAs(wiring, ADA_ID);
        holdCodeRow(wiring);
        answerAddressWritten(wiring, adaAfterConfirmedChange());
        wiring.sessionStore.failNext("deleteForUser", new Error("the session store refused the delete on purpose"));

        const { statements } = await wiring.database.statementsSentDuring(async () => await confirmWith(client, SHOWN_CODE));
        const afterTheWrite = statements.slice(indexOfStatementHolding(statements, AuthStatementAnswers.ADDRESS_WRITE)).map((statement) => statement.text);
        const failureRecord = (await recordsCapturedOnChannel(wiring.log, "Auth"))
            .find((record) => record.message.includes("their other sessions could not be revoked"));

        expect(afterTheWrite).toContain("commit");
        expect(afterTheWrite).not.toContain("rollback");
        expect(failureRecord?.level).toBe(LogLevel.ERROR);
        expect(failureRecord?.message).toContain("auth.streams.recheckInterval");
        expect(failureRecord?.context["userId"]).toBe(ADA_ID);
    });

    test("a confirmation whose revocation fails leaves the session it missed, which is a guest at its next request since its stamp is no longer the user's", async () =>
    {
        const { wiring, client } = await signedInAda();
        const elsewhere = await signedInAs(wiring, ADA_ID);

        holdCodeRow(wiring);
        answerAddressWritten(wiring, adaAfterConfirmedChange());
        wiring.sessionStore.failNext("deleteForUser", new Error("the session store refused the delete on purpose"));
        await confirmWith(client, SHOWN_CODE);

        expect(wiring.storedSessionCountOf(ADA_ID)).toBe(2);

        answerNextUserRead(wiring, adaAfterConfirmedChange());

        expect(await whoIs(elsewhere)).toEqual({ email: null, isAuthenticated: false });
    });

    test("a notice the mail server refuses leaves the change made and answered, with the event dispatched and the failure logged", async () =>
    {
        const { wiring, client } = await signedInAda();

        holdCodeRow(wiring);
        answerAddressWritten(wiring, adaAfterConfirmedChange());
        wiring.mailDriver.refuseRecipient(ADA_EMAIL);

        const confirmed = await confirmWith(client, SHOWN_CODE);

        expect(confirmed.response.status).toBe(200);
        expect((await jsonOf<{ user: { email: string } }>(confirmed)).user.email).toBe(NEW_EMAIL);
        expect(wiring.events.eventsOf(EmailChangedEvent)).toHaveLength(1);
        expect(wiring.mailDriver.sentMails).toEqual([]);
        expect((await recordsCapturedOnChannel(wiring.log, "Auth"))
            .some((record) => record.level === LogLevel.ERROR && record.context["mailKind"] === "email-change-notice")).toBe(true);
    });

    test("a notice that cannot be handed over at all leaves the change made and answered, and is logged with the user's id and neither address", async () =>
    {
        const { wiring, client } = await signedInAda({
            wiringOptions: {
                mailClasses: MAIL_CLASSES,
                queueModule: AuthModuleQueue.None,
                auth: { ...AuthModuleBoot.DEFAULT_AUTH_CONFIG, mail: { queued: true } },
            },
        });

        holdCodeRow(wiring);
        answerAddressWritten(wiring, adaAfterConfirmedChange());

        const confirmed = await confirmWith(client, SHOWN_CODE);
        const failureRecord = (await recordsCapturedOnChannel(wiring.log, "Auth"))
            .find((record) => record.message.includes("the notice of it could not be handed over"));

        expect(confirmed.response.status).toBe(200);
        expect(failureRecord?.context["userId"]).toBe(ADA_ID);
        expect(JSON.stringify(failureRecord?.context)).not.toContain(ADA_EMAIL);
        expect(JSON.stringify(failureRecord?.context)).not.toContain(NEW_EMAIL);
    });

    test("a write the unique index refuses, as when another change to the same address stood first, is answered EmailTakenException, with the transaction rolled back and nothing after it done", async () =>
    {
        const { wiring, client } = await signedInAda();

        holdCodeRow(wiring);
        wiring.database.failNextStatementContaining(
            AuthStatementAnswers.ADDRESS_WRITE,
            new UniqueViolationError("duplicate key value violates unique constraint", {
                sqlState: "23505",
                sql: "update \"users\"",
                parameterCount: 3,
                constraintName: "users_email_unique",
            })
        );

        const { result: refused, statements } = await wiring.database.statementsSentDuring(async () => await confirmWith(client, SHOWN_CODE));

        expect(refused.response.status).toBe(422);
        expect((await jsonOf<{ errors: unknown }>(refused)).errors).toEqual({ email: [EmailTakenException.MESSAGE] });
        expect(statements.slice(indexOfStatementHolding(statements, AuthStatementAnswers.ADDRESS_WRITE)).map((statement) => statement.text)).toContain("rollback");
        expect(wiring.events.eventsOf(EmailChangedEvent)).toEqual([]);
        expect(wiring.mailDriver.sentMails).toEqual([]);
    });
});

describe("What the module logs about a change of address", () =>
{
    test("no record the Auth module logs while a change is asked for, sent, confirmed and noticed holds either address or the code", async () =>
    {
        const { wiring, client } = await signedInAda();
        const bobsClient = await signedInAs(wiring, BOB_ID);

        await signedInAs(wiring, ADA_ID);
        holdCodeRow(wiring);
        answerAddressWritten(wiring, adaAfterConfirmedChange());
        wiring.sessionStore.failNext("deleteForUser", new Error("the session store refused the delete on purpose"));
        wiring.mailDriver.refuseRecipient(ADA_EMAIL);
        await confirmWith(client, SHOWN_CODE);
        answerCodeGiven(wiring, RENEWED_CHANGE_ID, BOB_NEW_EMAIL);
        wiring.mailDriver.failNextSendWith(new Error("the mail server is not answering"));
        await askFor(bobsClient, BOB_NEW_EMAIL);

        const authRecords = JSON.stringify((await recordsCapturedOnChannel(wiring.log, "Auth")).map((record) => [record.message, record.context]));

        expect(authRecords).toContain("their other sessions could not be revoked");
        expect(authRecords).toContain("could not be sent from inside the call");
        expect(authRecords).toContain("email-change-notice");
        expect(authRecords).toContain("email-change-code");

        for (const secret of [ADA_EMAIL, NEW_EMAIL, BOB_EMAIL, BOB_NEW_EMAIL, CODE, SHOWN_CODE])
        {
            expect(authRecords).not.toContain(secret);
        }
    });
});

describe("context.auth.resendEmailChangeCode() — a new code for the change that waits", () =>
{
    test("with no change waiting it answers `nothing-pending`, before asking whether it is too soon, and sends nothing", async () =>
    {
        const { wiring, client } = await signedInAda();

        const { result: resent, statements } = await wiring.database.statementsSentDuring(async () => await client.send("POST", "/email-change/resend"));

        expect(await bodyOf(resent)).toEqual({ outcome: "nothing-pending", error: null });
        expect(indexOfStatementHolding(statements, StatementFragment.asksWhetherTooSoon)).toBe(-1);
        expect(wiring.mailDriver.sentMails).toEqual([]);
    });

    test("with a change cancelled, a new code asked for is `nothing-pending`: what a cancelled change leaves holds no address to send it to", async () =>
    {
        const { wiring, client } = await signedInAda();

        holdCodeRow(wiring, { purpose: VerificationCodePurpose.CancelledAddressChange, email: null, codeHash: null, expiresAt: null });
        answerCodeUsability(wiring, false);

        const resent = await client.send("POST", "/email-change/resend");

        expect(await bodyOf(resent)).toEqual({ outcome: "nothing-pending", error: null });
        expect(wiring.mailDriver.sentMails).toEqual([]);
    });

    test("inside the gap it answers `too-soon`, writes nothing and sends nothing, before the address is looked up", async () =>
    {
        const { wiring, client } = await signedInAda();

        holdCodeRow(wiring);
        answerCodeUsability(wiring, true);

        const { result: resent, statements } = await wiring.database.statementsSentDuring(async () => await client.send("POST", "/email-change/resend"));

        expect(await bodyOf(resent)).toEqual({ outcome: "too-soon", error: null });
        expect(FakeOrmDatabase.writeTextsAmong(statements)).toEqual([]);
        expect(indexOfStatementHolding(statements, StatementFragment.asksWhetherAddressTaken)).toBe(-1);
        expect(wiring.mailDriver.sentMails).toEqual([]);
    });

    test("once the gap has passed it answers `requested`, with no password asked for and none verified, and mails a new code to the same new address", async () =>
    {
        const { wiring, client } = await signedInAda();

        holdCodeRow(wiring, { createdAt: AuthTestWiring.FROZEN_AT.minus(Duration.ofMinutes(20)), failedAttempts: 5 });
        answerCodeUsability(wiring, false);
        answerTooSoon(wiring, false);
        answerCodeGiven(wiring, RENEWED_CHANGE_ID);

        const resent = await client.send("POST", "/email-change/resend");

        expect(await bodyOf(resent)).toEqual({ outcome: EmailChangeRequestOutcome.Requested, error: null });
        expect(wiring.hashes.verificationCount).toBe(0);
        expect(AuthMailReading.lastSentTo(wiring.mailDriver.sentMails, NEW_EMAIL).kind).toBe("email-change-code");
        expect(wiring.mailDriver.sentMails).toHaveLength(1);
    });

    test("a new code is a new row for the same address in place of the old one, its tries and its two days counted afresh by the database", async () =>
    {
        const { wiring, client } = await signedInAda();

        holdCodeRow(wiring, { createdAt: AuthTestWiring.FROZEN_AT.minus(Duration.ofMinutes(20)), failedAttempts: 5 });
        answerCodeUsability(wiring, false);
        answerTooSoon(wiring, false);
        answerCodeGiven(wiring, RENEWED_CHANGE_ID);

        const { statements } = await wiring.database.statementsSentDuring(async () => await client.send("POST", "/email-change/resend"));
        const clearedAt = indexOfStatementHolding(statements, StatementFragment.clearsEarlierChanges);
        const newRow = FakeOrmDatabase.onlyStatementContaining(statements, StatementFragment.savesChange);

        expect(clearedAt).toBeGreaterThan(-1);
        expect(statements.indexOf(newRow)).toBeGreaterThan(clearedAt);
        expect(newRow.text).toBe("insert into \"email_verification_codes\" (\"id\", \"user_id\", \"purpose\", \"email\") values ($1, $2, $3, $4)");
        expect(newRow.parameters[0]).not.toBe(WAITING_CHANGE_ID);
        expect(newRow.parameters.slice(1)).toEqual([ADA_ID, VerificationCodePurpose.ProveNewAddress, NEW_EMAIL]);
    });

    test("sending a new code, inside the gap and once it has passed, dispatches no EmailChangeRequestedEvent: it is the same change", async () =>
    {
        const { wiring, client } = await signedInAda();

        holdCodeRow(wiring);
        answerCodeUsability(wiring, true);
        await client.send("POST", "/email-change/resend");
        answerCodeUsability(wiring, true);
        answerTooSoon(wiring, false);
        answerCodeGiven(wiring, RENEWED_CHANGE_ID);
        await client.send("POST", "/email-change/resend");

        expect(wiring.mailDriver.sentMails).toHaveLength(1);
        expect(wiring.events.eventsOf(EmailChangeRequestedEvent)).toEqual([]);
    });

    test("a user removed before the lock on their row is answered with a 404, and nothing is sent", async () =>
    {
        const { wiring, client } = await signedInAda();

        holdCodeRow(wiring);
        wiring.database.answerNoRowsToNextStatementContaining(StatementFragment.locksUserRow);

        const resent = await client.send("POST", "/email-change/resend");

        expect(resent.response.status).toBe(404);
        expect(wiring.mailDriver.sentMails).toEqual([]);
    });
});

describe("context.auth.cancelEmailChange()", () =>
{
    test("cancelling answers with no content, and turns the waiting change into a row with no address, no code and no expiry, never deleting it", async () =>
    {
        const { wiring, client } = await signedInAda();

        holdCodeRow(wiring);

        const { result: cancelled, statements } = await wiring.database.statementsSentDuring(async () => await client.send("POST", "/email-change/cancel"));
        const cancelling = FakeOrmDatabase.onlyStatementContaining(statements, StatementFragment.cancelsChange);

        expect(cancelled.response.status).toBe(204);
        expect(cancelling.text).toBe(
            "update \"email_verification_codes\" set \"purpose\" = $1, \"email\" = $2, \"code_hash\" = $3, \"expires_at\" = $4 " +
            "where \"email_verification_codes\".\"user_id\" = $5 and \"email_verification_codes\".\"purpose\" = $6"
        );
        expect(cancelling.parameters).toEqual([VerificationCodePurpose.CancelledAddressChange, null, null, null, ADA_ID, VerificationCodePurpose.ProveNewAddress]);
        expect(FakeOrmDatabase.writeTextsAmong(statements)).toEqual([cancelling.text]);
    });

    test("cancelling asks for no password: the password was checked when the change was asked for", async () =>
    {
        const { wiring, client } = await signedInAda();

        holdCodeRow(wiring);

        const cancelled = await client.send("POST", "/email-change/cancel");

        expect(cancelled.response.status).toBe(204);
        expect(wiring.hashes.verificationCount).toBe(0);
    });

    test("cancelling with nothing waiting is answered the same and writes no row: its one statement changes only a waiting change, leaving what an earlier cancel left as it is", async () =>
    {
        const { wiring, client } = await signedInAda();

        const { result: cancelled, statements } = await wiring.database.statementsSentDuring(async () => await client.send("POST", "/email-change/cancel"));
        const cancelling = FakeOrmDatabase.onlyStatementContaining(statements, StatementFragment.cancelsChange);

        expect(cancelled.response.status).toBe(204);
        expect(FakeOrmDatabase.writeTextsAmong(statements)).toEqual([cancelling.text]);
        expect(cancelling.parameters.at(-1)).toBe(VerificationCodePurpose.ProveNewAddress);
    });

    test("cancelling does not reset the gap: a corrected request made at once is `too-soon`, and nothing is saved or sent", async () =>
    {
        const { wiring, client } = await signedInAda();

        holdCodeRow(wiring, { purpose: VerificationCodePurpose.CancelledAddressChange, email: null, codeHash: null, expiresAt: null });

        const { result: corrected, statements } = await wiring.database.statementsSentDuring(async () => await askFor(client, OTHER_NEW_EMAIL));

        expect(await bodyOf(corrected)).toEqual({ outcome: "too-soon", error: null });
        expect(FakeOrmDatabase.writeTextsAmong(statements)).toEqual([]);
        expect(wiring.mailDriver.sentMails).toEqual([]);
    });

    test("a cancel, a request answered `too-soon` and a new code asked for with nothing waiting dispatch no EmailChangeRequestedEvent, where the first request dispatched one", async () =>
    {
        const { wiring, client } = await signedInAda();

        answerCodeGiven(wiring);
        await askFor(client, NEW_EMAIL);
        await client.send("POST", "/email-change/cancel");
        await askFor(client, OTHER_NEW_EMAIL);
        wiring.database.answerNoRowsToNextStatementContaining(StatementFragment.readsWaitingChange);

        const resent = await client.send("POST", "/email-change/resend");

        expect(await bodyOf(resent)).toEqual({ outcome: "nothing-pending", error: null });
        expect(wiring.events.eventsOf(EmailChangeRequestedEvent).map((event) => event.requestedEmail)).toEqual([NEW_EMAIL]);
    });
});

describe("The gap between two codes for a change of address", () =>
{
    test("the gap counts the user's waiting and cancelled changes alike for two minutes by the database's clock, whatever their code's tries or expiry, and leaves out a change whose email could not be sent", async () =>
    {
        const { wiring, client } = await signedInAda();

        holdCodeRow(wiring);

        const { statements } = await wiring.database.statementsSentDuring(async () => await askFor(client, OTHER_NEW_EMAIL));
        const gapCheck = FakeOrmDatabase.onlyStatementContaining(statements, StatementFragment.asksWhetherTooSoon);

        expect(gapCheck.text).toEndWith(
            "where \"email_verification_codes\".\"user_id\" = $1 and \"email_verification_codes\".\"purpose\" = any($2) " +
            "and \"email_verification_codes\".\"send_failed_at\" is null and \"email_verification_codes\".\"created_at\" > (now() - $3::interval)) as \"c0\""
        );
        expect(gapCheck.parameters).toEqual([
            ADA_ID,
            [VerificationCodePurpose.ProveNewAddress, VerificationCodePurpose.CancelledAddressChange],
            "PT120S",
        ]);
    });

    test("a request for another address inside the gap is `too-soon`, and the change that waited still waits: nothing is saved, sent or dispatched", async () =>
    {
        const { wiring, client } = await signedInAda();

        holdCodeRow(wiring);

        const { result: asked, statements } = await wiring.database.statementsSentDuring(async () => await askFor(client, OTHER_NEW_EMAIL));

        expect(await bodyOf(asked)).toEqual({ outcome: "too-soon", error: null });
        expect(FakeOrmDatabase.writeTextsAmong(statements)).toEqual([]);
        expect(wiring.mailDriver.sentMails).toEqual([]);
        expect(wiring.events.eventsOf(EmailChangeRequestedEvent)).toEqual([]);
    });

    test("once the gap has passed, a request for another address takes the place of what the earlier change left, and its code goes to the other address", async () =>
    {
        const { wiring, client } = await signedInAda();

        holdCodeRow(wiring, { purpose: VerificationCodePurpose.CancelledAddressChange, email: null, codeHash: null, expiresAt: null });
        answerTooSoon(wiring, false);
        answerCodeGiven(wiring, RENEWED_CHANGE_ID, OTHER_NEW_EMAIL);

        const { result: asked, statements } = await wiring.database.statementsSentDuring(async () => await askFor(client, OTHER_NEW_EMAIL));
        const clearing = FakeOrmDatabase.onlyStatementContaining(statements, StatementFragment.clearsEarlierChanges);
        const saving = FakeOrmDatabase.onlyStatementContaining(statements, StatementFragment.savesChange);

        expect(await bodyOf(asked)).toEqual({ outcome: EmailChangeRequestOutcome.Requested, error: null });
        expect(clearing.parameters).toEqual([ADA_ID, [VerificationCodePurpose.ProveNewAddress, VerificationCodePurpose.CancelledAddressChange]]);
        expect(statements.indexOf(saving)).toBeGreaterThan(statements.indexOf(clearing));
        expect(saving.parameters[3]).toBe(OTHER_NEW_EMAIL);
        expect(AuthMailReading.lastSentTo(wiring.mailDriver.sentMails, OTHER_NEW_EMAIL).kind).toBe("email-change-code");
    });
});

describe("A code whose email could not be sent, with auth mail sent inside the call", () =>
{
    test("a code the mail server refuses: the call answers `send-failed` with AuthMailNotSentError, whose cause is the mail module's refusal, and the request does not fail", async () =>
    {
        const { wiring, client } = await signedInAda();

        answerCodeGiven(wiring);
        wiring.mailDriver.refuseRecipient(NEW_EMAIL);

        const asked = await askFor(client, NEW_EMAIL);

        expect(asked.response.status).toBe(200);
        expect(await bodyOf(asked)).toEqual({
            outcome: EmailChangeRequestOutcome.SendFailed,
            error: { name: "AuthMailNotSentError", mailKind: "email-change-code", causeName: MailRejectedError.displayName },
        });
    });

    test("a code that could not be sent is taken back on the row it was given to, which is kept with no code, no expiry and the time the send failed", async () =>
    {
        const { wiring, client } = await signedInAda();

        answerCodeGiven(wiring);
        wiring.mailDriver.refuseRecipient(NEW_EMAIL);

        const { statements } = await wiring.database.statementsSentDuring(async () => await askFor(client, NEW_EMAIL));
        const recordedFailure = FakeOrmDatabase.onlyStatementContaining(statements, StatementFragment.recordsFailedSend);

        expect(recordedFailure.text).toBe(
            "update \"email_verification_codes\" set \"code_hash\" = $1, \"expires_at\" = $2, \"send_failed_at\" = now() " +
            "where \"email_verification_codes\".\"id\" = $3"
        );
        expect(recordedFailure.parameters).toEqual([null, null, WAITING_CHANGE_ID]);
        expect(FakeOrmDatabase.writeTextsAmong(statements.slice(statements.indexOf(recordedFailure))).filter((statementText) => statementText.startsWith("delete"))).toEqual([]);
    });

    test("a request whose code could not be sent still dispatches EmailChangeRequestedEvent once, since the change was saved", async () =>
    {
        const { wiring, client } = await signedInAda();

        answerCodeGiven(wiring);
        wiring.mailDriver.refuseRecipient(NEW_EMAIL);
        await askFor(client, NEW_EMAIL);

        expect(wiring.events.onlyEventOf(EmailChangeRequestedEvent).requestedEmail).toBe(NEW_EMAIL);
    });

    test("what an app's route that answers the outcome sends for a failed send is the outcome alone, the error staying on the server", async () =>
    {
        const { wiring, client } = await signedInAda();

        answerCodeGiven(wiring);
        wiring.mailDriver.refuseRecipient(NEW_EMAIL);

        const asked = await client.send("POST", "/email-change/outcome-only", { json: { email: NEW_EMAIL, currentPassword: PASSWORD } });

        expect(asked.response.status).toBe(200);
        expect(await asked.response.text()).toBe(JSON.stringify({ outcome: EmailChangeRequestOutcome.SendFailed }));
    });

    test("a route that throws the report's error is answered a 500 that names neither the error, the address nor the mail server", async () =>
    {
        const { wiring, client } = await signedInAda();

        answerCodeGiven(wiring);
        wiring.mailDriver.refuseRecipient(NEW_EMAIL);

        const asked = await client.send("POST", "/email-change/throwing", { json: { email: NEW_EMAIL, currentPassword: PASSWORD } });
        const body = await asked.response.text();

        expect(asked.response.status).toBe(500);
        expect(JSON.parse(body)).toEqual(SERVER_ERROR_BODY);
        expect(body).not.toContain(NEW_EMAIL);
        expect(body).not.toContain("refused");
    });

    test("after a code that could not be sent, a new code asked for at once is `requested`, asks for no password, and arrives at the same address", async () =>
    {
        const { wiring, client } = await signedInAda();

        holdCodeRow(wiring, { codeHash: null, expiresAt: null, sendFailedAt: AuthTestWiring.FROZEN_AT });
        answerCodeUsability(wiring, false);
        // The gap leaves out a change whose email could not be sent, by
        // its `send_failed_at is null` condition, which the fake does not
        // evaluate: Postgres answers that nothing holds the gap.
        answerTooSoon(wiring, false);
        answerCodeGiven(wiring, RENEWED_CHANGE_ID);

        const resent = await client.send("POST", "/email-change/resend");

        expect(await bodyOf(resent)).toEqual({ outcome: EmailChangeRequestOutcome.Requested, error: null });
        expect(wiring.hashes.verificationCount).toBe(0);
        expect(AuthMailReading.lastSentTo(wiring.mailDriver.sentMails, NEW_EMAIL).kind).toBe("email-change-code");
    });

    test("a new code the mail server refuses is `send-failed`, and the change is kept for the same address, its failure recorded on the new row", async () =>
    {
        const { wiring, client } = await signedInAda();

        holdCodeRow(wiring, { createdAt: AuthTestWiring.FROZEN_AT.minus(Duration.ofMinutes(20)) });
        answerCodeUsability(wiring, false);
        answerTooSoon(wiring, false);
        answerCodeGiven(wiring, RENEWED_CHANGE_ID);
        wiring.mailDriver.refuseRecipient(NEW_EMAIL);

        const { result: resent, statements } = await wiring.database.statementsSentDuring(async () => await client.send("POST", "/email-change/resend"));

        expect((await jsonOf<{ outcome: string }>(resent)).outcome).toBe(EmailChangeRequestOutcome.SendFailed);
        expect(FakeOrmDatabase.onlyStatementContaining(statements, StatementFragment.savesChange).parameters[3]).toBe(NEW_EMAIL);
        expect(FakeOrmDatabase.onlyStatementContaining(statements, StatementFragment.recordsFailedSend).parameters.at(-1)).toBe(RENEWED_CHANGE_ID);
    });
});

describe("A change of address whose emails are queued on a `sync` connection", () =>
{
    /**
     * Ada signed in, in an app whose auth mail is queued on the real
     * Queue module's `sync` connection, so each email's job runs inside
     * the call that queues it.
     */
    async function signedInAdaQueuingOnSync(): Promise<{ readonly wiring: AuthTestWiring; readonly client: SignedInClient }>
    {
        return await signedInAda({
            wiringOptions: { mailClasses: MAIL_CLASSES, queueModule: AuthModuleQueue.Module, auth: QUEUED_AUTH_CONFIG },
        });
    }

    /** The errors the Queue channel holds: what a job's exception chain reports when the job fails. */
    async function jobFailuresReported(wiring: AuthTestWiring): Promise<readonly LogRecord[]>
    {
        return (await recordsCapturedOnChannel(wiring.log, "Queue")).filter((record) => record.level === LogLevel.ERROR);
    }

    test("the code's job runs inside the call that asks for the change: the code is given to the change and mailed to the new address before the call answers `requested`", async () =>
    {
        const { wiring, client } = await signedInAdaQueuingOnSync();

        answerCodeGiven(wiring);

        const { result: asked, statements } = await wiring.database.statementsSentDuring(async () => await askFor(client, NEW_EMAIL));
        const codeMail = AuthMailReading.lastSentTo(wiring.mailDriver.sentMails, NEW_EMAIL);

        expect(await bodyOf(asked)).toEqual({ outcome: EmailChangeRequestOutcome.Requested, error: null });
        expect(FakeOrmDatabase.onlyStatementContaining(statements, StatementFragment.givesWaitingChangeItsCode).parameters[2]).toBe(ADA_ID);
        expect(codeMail.kind).toBe("email-change-code");
        expect(codeMail.code ?? "").toMatch(SHOWN_CODE_PATTERN);
        expect(wiring.mailDriver.sentMails).toHaveLength(1);
    });

    test("the notice of a confirmed change is mailed inside the confirming call too, its job handing the mail class the new address and the time of the change and nothing else", async () =>
    {
        const { wiring, client } = await signedInAdaQueuingOnSync();

        holdCodeRow(wiring);
        answerAddressWritten(wiring, adaAfterConfirmedChange());

        const confirmed = await confirmWith(client, SHOWN_CODE);
        const [notice] = wiring.mailDriver.sentMails;
        const readNotice = AuthMailReading.lastSentTo(wiring.mailDriver.sentMails, ADA_EMAIL);

        expect(confirmed.response.status).toBe(200);
        expect([readNotice.kind, readNotice.newEmail]).toEqual(["email-change-notice", NEW_EMAIL]);
        expect(notice?.text ?? "").toContain(`CHANGED-AT-MS:${String(AuthTestWiring.FROZEN_AT.toEpochMilliseconds())}`);
        expect(notice === undefined ? [] : propsHandedTo(notice)).toEqual(["changedAt", "newEmail"]);
    });

    test("a code the mail server refuses is answered `send-failed` with AuthMailNotSentError, whose cause is the mail module's refusal, though the job that sent it failed: the request does not fail", async () =>
    {
        const { wiring, client } = await signedInAdaQueuingOnSync();

        answerCodeGiven(wiring);
        wiring.mailDriver.refuseRecipient(NEW_EMAIL);

        const asked = await askFor(client, NEW_EMAIL);

        expect(asked.response.status).toBe(200);
        expect(await bodyOf(asked)).toEqual({
            outcome: EmailChangeRequestOutcome.SendFailed,
            error: { name: "AuthMailNotSentError", mailKind: "email-change-code", causeName: MailRejectedError.displayName },
        });
    });

    test("a request whose code could not be sent still dispatches EmailChangeRequestedEvent once, since the change was saved before its job ran", async () =>
    {
        const { wiring, client } = await signedInAdaQueuingOnSync();

        answerCodeGiven(wiring);
        wiring.mailDriver.refuseRecipient(NEW_EMAIL);
        await askFor(client, NEW_EMAIL);

        expect(wiring.events.onlyEventOf(EmailChangeRequestedEvent).requestedEmail).toBe(NEW_EMAIL);
    });

    test("the failed job takes the code back on the row it was given to, which is kept with no code, no expiry and the time of the failure, and the job's failure rolls none of it back", async () =>
    {
        const { wiring, client } = await signedInAdaQueuingOnSync();

        answerCodeGiven(wiring);
        wiring.mailDriver.refuseRecipient(NEW_EMAIL);

        const { statements } = await wiring.database.statementsSentDuring(async () => await askFor(client, NEW_EMAIL));
        const recordedFailure = FakeOrmDatabase.onlyStatementContaining(statements, StatementFragment.recordsFailedSend);
        const sentAfterTheFailure = statements.slice(statements.indexOf(recordedFailure) + 1).map((statement) => statement.text);

        expect(recordedFailure.parameters).toEqual([null, null, WAITING_CHANGE_ID]);
        expect(sentAfterTheFailure.filter((statementText) => statementText === "rollback" || statementText.startsWith("delete"))).toEqual([]);
    });

    test("a code the mail server refuses is reported once, by the job's exception chain on the Queue channel, and the call that queued it logs no second record of it", async () =>
    {
        const { wiring, client } = await signedInAdaQueuingOnSync();

        answerCodeGiven(wiring);
        wiring.mailDriver.refuseRecipient(NEW_EMAIL);
        await askFor(client, NEW_EMAIL);

        const failures = await jobFailuresReported(wiring);
        const authErrors = (await recordsCapturedOnChannel(wiring.log, "Auth")).filter((record) => record.level === LogLevel.ERROR);

        expect(failures.map((record) => [record.context["job"], record.context["connection"]])).toEqual([["SendAuthMailJob", "sync"]]);
        expect(String(failures[0]?.context["error"])).toContain("The email-change-code email could not be sent");
        expect(authErrors).toEqual([]);
    });

    test("after a code that could not be sent, a new code asked for at once is `requested`, asks for no password, and its job mails it to the same address inside the call", async () =>
    {
        const { wiring, client } = await signedInAdaQueuingOnSync();

        holdCodeRow(wiring, { codeHash: null, expiresAt: null, sendFailedAt: AuthTestWiring.FROZEN_AT });
        answerCodeUsability(wiring, false);
        // The gap leaves out a change whose email could not be sent, by
        // its `send_failed_at is null` condition, which the fake does not
        // evaluate: Postgres answers that nothing holds the gap.
        answerTooSoon(wiring, false);
        answerCodeGiven(wiring, RENEWED_CHANGE_ID);

        const resent = await client.send("POST", "/email-change/resend");

        expect(await bodyOf(resent)).toEqual({ outcome: EmailChangeRequestOutcome.Requested, error: null });
        expect(wiring.hashes.verificationCount).toBe(0);
        expect(AuthMailReading.lastSentTo(wiring.mailDriver.sentMails, NEW_EMAIL).kind).toBe("email-change-code");
        expect(wiring.mailDriver.sentMails).toHaveLength(1);
    });

    test("a new code the mail server refuses is `send-failed` too, and its job records the failure on the new row, which is for the same address", async () =>
    {
        const { wiring, client } = await signedInAdaQueuingOnSync();

        holdCodeRow(wiring, { createdAt: AuthTestWiring.FROZEN_AT.minus(Duration.ofMinutes(20)) });
        answerCodeUsability(wiring, false);
        answerTooSoon(wiring, false);
        answerCodeGiven(wiring, RENEWED_CHANGE_ID);
        wiring.mailDriver.refuseRecipient(NEW_EMAIL);

        const { result: resent, statements } = await wiring.database.statementsSentDuring(async () => await client.send("POST", "/email-change/resend"));

        expect(await bodyOf(resent)).toEqual({
            outcome: EmailChangeRequestOutcome.SendFailed,
            error: { name: "AuthMailNotSentError", mailKind: "email-change-code", causeName: MailRejectedError.displayName },
        });
        expect(FakeOrmDatabase.onlyStatementContaining(statements, StatementFragment.savesChange).parameters[3]).toBe(NEW_EMAIL);
        expect(FakeOrmDatabase.onlyStatementContaining(statements, StatementFragment.recordsFailedSend).parameters.at(-1)).toBe(RENEWED_CHANGE_ID);
    });

    test("a notice the mail server refuses leaves the change made and answered, with EmailChangedEvent dispatched", async () =>
    {
        const { wiring, client } = await signedInAdaQueuingOnSync();

        holdCodeRow(wiring);
        answerAddressWritten(wiring, adaAfterConfirmedChange());
        wiring.mailDriver.refuseRecipient(ADA_EMAIL);

        const confirmed = await confirmWith(client, SHOWN_CODE);

        expect(confirmed.response.status).toBe(200);
        expect((await jsonOf<{ user: { email: string } }>(confirmed)).user.email).toBe(NEW_EMAIL);
        expect(wiring.events.eventsOf(EmailChangedEvent)).toHaveLength(1);
        expect(wiring.mailDriver.sentMails).toEqual([]);
    });

    test("a notice the mail server refuses is reported once, by its job, whose payload held both addresses, and the report names neither, nor is the notice logged as one that could not be handed over", async () =>
    {
        const { wiring, client } = await signedInAdaQueuingOnSync();

        holdCodeRow(wiring);
        answerAddressWritten(wiring, adaAfterConfirmedChange());
        wiring.mailDriver.refuseRecipient(ADA_EMAIL);
        await confirmWith(client, SHOWN_CODE);

        const failures = await jobFailuresReported(wiring);
        const reportedText = JSON.stringify(failures.map((record) => [record.message, record.context]));
        const authRecords = await recordsCapturedOnChannel(wiring.log, "Auth");

        expect(failures.map((record) => record.context["job"])).toEqual(["SendAuthMailJob"]);
        expect(String(failures[0]?.context["error"])).toContain("The email-change-notice email could not be sent");
        expect(reportedText).not.toContain(ADA_EMAIL);
        expect(reportedText).not.toContain(NEW_EMAIL);
        expect(authRecords.filter((record) => record.message.includes("could not be handed over"))).toEqual([]);
    });
});

describe("What else cancels a change that waits", () =>
{
    test("a password set through a reset link deletes the change that waited, in the transaction that stores the new hash", async () =>
    {
        const { wiring } = await signedInAda();
        const resetLink = AuthLinkTokenFormat.generate();

        wiring.database.hold(RESET_LINKS_TABLE, [{
            id: RESET_LINK_ID,
            user_id: ADA_ID,
            token_hash: resetLink.hash,
            email: ADA_EMAIL,
            expires_at: AuthTestWiring.FROZEN_AT.plus(Duration.ofMinutes(10)),
            created_at: AuthTestWiring.FROZEN_AT,
        }]);
        // The link is used up by a DELETE … RETURNING, whose answer the
        // fake does not give: Postgres hands back the row it deleted.
        AuthStatementAnswers.resetLinkUsable(wiring.database);
        AuthStatementAnswers.passwordWritten(wiring.database, NEW_STAMP);

        const { statements } = await wiring.database.statementsSentDuring(
            async () => await Passwords.reset({ token: resetLink.token, password: "a brand new passphrase" })
        );
        const hashWrittenAt = indexOfStatementHolding(statements, AuthStatementAnswers.PASSWORD_WRITE);
        const deletingTheChange = statements.slice(hashWrittenAt, indexOfCommitAfter(statements, hashWrittenAt))
            .filter((statement) => statement.text.startsWith(`delete from "${CODES_TABLE}"`));

        expect(deletingTheChange.map((statement) => [statement.text, statement.parameters])).toEqual([[
            `delete from "${CODES_TABLE}" where "${CODES_TABLE}"."user_id" = $1 and "${CODES_TABLE}"."purpose" = $2`,
            [ADA_ID, VerificationCodePurpose.ProveNewAddress],
        ]]);
    });

    test("Passwords.set() deletes the change that waited too, in the transaction that stores the new hash", async () =>
    {
        const { wiring } = await signedInAda();

        AuthStatementAnswers.passwordWritten(wiring.database, NEW_STAMP);

        const { statements } = await wiring.database.statementsSentDuring(async () => await Passwords.set(ADA_ID, "a brand new passphrase"));
        const hashWrittenAt = indexOfStatementHolding(statements, AuthStatementAnswers.PASSWORD_WRITE);
        const deletingTheChange = statements.slice(hashWrittenAt, indexOfCommitAfter(statements, hashWrittenAt))
            .filter((statement) => statement.text.startsWith(`delete from "${CODES_TABLE}"`));

        expect(deletingTheChange.map((statement) => statement.parameters)).toEqual([[ADA_ID, VerificationCodePurpose.ProveNewAddress]]);
    });

    test("the person's own change of password leaves the change that waits: they proved their password, as asking for the change did", async () =>
    {
        const { wiring, client } = await signedInAda();

        holdCodeRow(wiring);
        AuthStatementAnswers.passwordWritten(wiring.database, NEW_STAMP);

        const { result: changed, statements } = await wiring.database.statementsSentDuring(
            async () => await client.send("POST", "/change-password", { json: { currentPassword: PASSWORD, password: "a brand new passphrase" } })
        );

        expect(changed.response.status).toBe(204);
        expect(FakeOrmDatabase.writeTextsAmong(statements).filter((statementText) => statementText.includes(CODES_TABLE))).toEqual([]);
    });
});

describe("An address another account takes while the change waits", () =>
{
    /** Ada's change to `NEW_EMAIL` waits with `CODE`, and Carol, who signed up since, has that address. */
    async function adaWithHerNewAddressTaken(): Promise<{ readonly wiring: AuthTestWiring; readonly client: SignedInClient }>
    {
        const { wiring, client } = await signedInAda({ otherUsers: [bob(), { id: 3, email: NEW_EMAIL, firstName: "Carol" }] });

        holdCodeRow(wiring);

        return { wiring: wiring, client: client };
    }

    test("a new code asked for is refused as a failed check of the email field, and the change is left waiting: nothing is written or sent", async () =>
    {
        const { wiring, client } = await adaWithHerNewAddressTaken();

        answerCodeUsability(wiring, true);
        answerTooSoon(wiring, false);

        const { result: refused, statements } = await wiring.database.statementsSentDuring(async () => await client.send("POST", "/email-change/resend"));

        expect(refused.response.status).toBe(422);
        expect((await jsonOf<{ errors: unknown }>(refused)).errors).toEqual({ email: [EmailTakenException.MESSAGE] });
        expect(FakeOrmDatabase.writeTextsAmong(statements)).toEqual([]);
        expect(wiring.mailDriver.sentMails).toEqual([]);
    });

    test("the right code is refused the same way, nothing is changed, and no try is counted", async () =>
    {
        const { wiring, client } = await adaWithHerNewAddressTaken();

        const { result: refused, statements } = await wiring.database.statementsSentDuring(async () => await confirmWith(client, SHOWN_CODE));

        expect(refused.response.status).toBe(422);
        expect((await jsonOf<{ errors: unknown }>(refused)).errors).toEqual({ email: [EmailTakenException.MESSAGE] });
        expect(FakeOrmDatabase.onlyStatementContaining(statements, StatementFragment.asksWhetherAddressTaken).parameters).toEqual([NEW_EMAIL, ADA_ID]);
        expect(FakeOrmDatabase.writeTextsAmong(statements)).toEqual([]);
        expect(wiring.events.eventsOf(EmailChangedEvent)).toEqual([]);
    });

    test("the refusal leaves the change and its code as they were, so once the address is free again the same code confirms the change", async () =>
    {
        const { wiring, client } = await adaWithHerNewAddressTaken();

        const { result: refused, statements: refusedStatements } = await wiring.database.statementsSentDuring(async () => await confirmWith(client, SHOWN_CODE));

        expect(refused.response.status).toBe(422);
        expect(FakeOrmDatabase.writeTextsAmong(refusedStatements)).toEqual([]);

        // Carol's account is deleted, which frees the address.
        wiring.database.replaceHeldRows(TestUsersTable.TABLE_NAME, [
            TestUsersTable.heldRow({ passwordHash: fixtureHashes.password }),
            TestUsersTable.heldRow(bob()),
        ]);
        answerAddressWritten(wiring, adaAfterConfirmedChange());

        const { result: confirmed, statements } = await wiring.database.statementsSentDuring(async () => await confirmWith(client, SHOWN_CODE));

        expect(confirmed.response.status).toBe(200);
        expect((await jsonOf<{ user: { email: string } }>(confirmed)).user.email).toBe(NEW_EMAIL);
        expect(FakeOrmDatabase.onlyStatementContaining(statements, AuthStatementAnswers.ADDRESS_WRITE).parameters[0]).toBe(NEW_EMAIL);
    });
});
