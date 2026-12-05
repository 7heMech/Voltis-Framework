import { describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { VerificationCodeFormat } from "@voltis/modules/Auth/Codes/VerificationCodeFormat";
import { VerificationCodeStore } from "@voltis/modules/Auth/Codes/VerificationCodeStore";
import { EmailVerification } from "@voltis/modules/Auth/EmailVerification";
import { PendingEmailChangeCodeState } from "@voltis/modules/Auth/Enums/PendingEmailChangeCodeState";
import { UserIdType } from "@voltis/modules/Auth/Enums/UserIdType";
import { VerificationCodePurpose } from "@voltis/modules/Auth/Enums/VerificationCodePurpose";
import { AuthTableMissingError } from "@voltis/modules/Auth/Errors/AuthTableMissingError";
import { InvalidVerificationCodeException } from "@voltis/modules/Auth/Exceptions/InvalidVerificationCodeException";
import { AuthDatabaseSource } from "@voltis/modules/Auth/Internal/AuthDatabaseSource";
import { ConfiguredAuth } from "@voltis/modules/Auth/Internal/ConfiguredAuth";
import type { UsersTable } from "@voltis/modules/Auth/Internal/UsersTable";
import type { LockedUserRow } from "@voltis/modules/Auth/Types/LockedUserRow";
import type { NewVerificationCode } from "@voltis/modules/Auth/Types/NewVerificationCode";
import type { WaitingAddressChange } from "@voltis/modules/Auth/Types/WaitingAddressChange";
import { QueryExecutionError } from "@voltis/modules/Database/Errors/QueryExecutionError";
import type { DatabaseRow } from "@voltis/modules/Database/Types/DatabaseRow";
import type { DatabaseValue } from "@voltis/modules/Database/Types/DatabaseValue";
import { Instant } from "@voltis/modules/DateTime/Instant";
import { FailureCapture } from "@voltis/modules/Testing/Internal/Assertions/FailureCapture";
import { AuthTestWiring } from "@voltis/modules/Testing/Internal/Auth/AuthTestWiring";
import { TestUsersTable } from "@voltis/modules/Testing/Internal/Auth/TestUsersTable";
import { TestVerificationCodes } from "@voltis/modules/Testing/Internal/Auth/TestVerificationCodes";
import type { HeldVerificationCodeRowValues } from "@voltis/modules/Testing/Internal/Auth/TestVerificationCodes";
import type { FakeOrmAnswer, FakeOrmStatement } from "@voltis/modules/Testing/Internal/Database/FakeOrmDatabase";

/**
 * The store of the email verification codes table, driven through its
 * own methods over the fake database, with the user's row locked
 * through the users table as every caller locks it.
 *
 * A code is short, so what keeps it safe is in the statements: only its
 * password hash is stored, a check reads only a code that still works
 * for the address the account has now, a wrong try is counted in one
 * statement the database adds to, and a used-up, cancelled or unsent
 * row is kept or passed over as the gap between codes needs. The rows of
 * a change of email address live here too: one row per change, a new
 * row for a new code, never an old row rewritten. Each is pinned by the
 * statement's text and the values bound into it, and by what the store
 * does with the answer the database gives. Every read of a change also
 * applies `auth.emailChange.pendingExpiry` itself, so a change kept too
 * long does nothing even before the prune has removed its row.
 */

const CODES_TABLE = TestVerificationCodes.TABLE_NAME;

/** How long a code lasts, the wait for the next one, the most tries, and how long a change may wait: the module's defaults. */
const CODE_LIFETIME_MS = 15 * 60 * 1000;
const RESEND_AFTER_MS = 2 * 60 * 1000;
const MAX_ATTEMPTS = 5;
const PENDING_EXPIRY_MS = 2 * 24 * 60 * 60 * 1000;

/** What a case drives: the store over the wiring's fake database, and the users table it locks a user through. */
type CodeStoreFixture = {
    readonly wiring: AuthTestWiring;
    readonly store: VerificationCodeStore;
    readonly usersTable: UsersTable;
};

/**
 * A code store over the wiring's fake database, which holds one user,
 * Ada, with id 1 and `heldUser` over the defaults. The store is built as
 * the Auth module builds its own, over the app's configured users table
 * and the counting hash manager.
 */
async function codeStoreFor(heldUser: Parameters<typeof TestUsersTable.heldRow>[0] = {}): Promise<CodeStoreFixture>
{
    const wiring = await AuthTestWiring.create({ heldUsers: [TestUsersTable.heldRow(heldUser)] });
    const configuredAuth = new ConfiguredAuth(new AuthDatabaseSource(wiring.container), UserIdType.Bigint);

    configuredAuth.configure({ users: TestUsersTable.forAuthConfigure(TestUsersTable.bigint) });

    return {
        wiring: wiring,
        store: new VerificationCodeStore(configuredAuth, wiring.hashes, CODES_TABLE, UserIdType.Bigint),
        usersTable: configuredAuth.usersTable("The code store's suite"),
    };
}

/** Runs `work` with Ada's row locked, as every caller of the store does; fails loud when the lock found no row. */
async function underLock<ResultType>(fixture: CodeStoreFixture, work: (lockedUser: LockedUserRow) => Promise<ResultType>): Promise<ResultType>
{
    return await fixture.usersTable.lockRow(1, async (lockedUser) =>
    {
        if (lockedUser === null)
        {
            throw new Error("The users table found no row to lock, so the case's held user is missing.");
        }

        return await work(lockedUser);
    });
}

/** A code row the fake holds for Ada, with the hash of `code`. */
async function heldCodeRow(fixture: CodeStoreFixture, code: string, values: HeldVerificationCodeRowValues = {}): Promise<DatabaseRow>
{
    return TestVerificationCodes.heldRow({ codeHash: await fixture.wiring.hashes.make(code), ...values });
}

/** The statements sent since `mark`, the count of statements a case read before it acted. */
function statementsSince(fixture: CodeStoreFixture, mark: number): readonly FakeOrmStatement[]
{
    return fixture.wiring.database.statements().slice(mark);
}

/** The one statement that begins with `leadingText`; fails naming how many did otherwise. */
function onlyStatementBeginning(fixture: CodeStoreFixture, leadingText: string): FakeOrmStatement
{
    const matching = fixture.wiring.database.statements().filter((statement) => statement.text.startsWith(leadingText));
    const [onlyMatch] = matching;

    if (onlyMatch === undefined || matching.length !== 1)
    {
        throw new Error(`Expected one statement beginning '${leadingText}', and ${String(matching.length)} were sent.`);
    }

    return onlyMatch;
}

/** The value bound to the placeholder that follows `conditionText` in `statement`; fails loud when there is none. */
function boundValueAfter(statement: FakeOrmStatement, conditionText: string): unknown
{
    const placeholderIndex = statement.text.indexOf(`${conditionText} $`);

    if (placeholderIndex === -1)
    {
        throw new Error(`The statement holds no condition '${conditionText} $n': ${statement.text}`);
    }

    const placeholderNumber = Number(/^\$(\d+)/.exec(statement.text.slice(placeholderIndex + conditionText.length + 1))?.[1]);

    return statement.parameters[placeholderNumber - 1];
}

/** The text of `statement` from its `where` on, up to what follows the conditions. */
function conditionsOf(statement: FakeOrmStatement): string
{
    return (statement.text.split(" where ")[1] ?? "").split(/ returning | order by |\) as "/)[0] ?? "";
}

/** An answer to an UPDATE … RETURNING whose one row holds `cells`, under the aliases the statement returns them as. */
function answerReturning(cells: readonly DatabaseValue[]): (answer: FakeOrmAnswer) => FakeOrmAnswer
{
    return function(): FakeOrmAnswer
    {
        const columnNames = cells.map((_, index) => `c${String(index)}`);

        return { rows: [Object.fromEntries(cells.map((cell, index) => [`c${String(index)}`, cell]))], affectedCount: 1, columnNames: columnNames };
    };
}

/** A new code with its hash, made as the sender makes one. */
async function newCodeFrom(fixture: CodeStoreFixture): Promise<NewVerificationCode>
{
    return await fixture.store.makeCode();
}

/** Ada's waiting change of address, as the store reads one back. */
const WAITING_CHANGE: WaitingAddressChange = {
    id: "the-waiting-change",
    emailAddress: "ada@new.example.test",
    codeAskedForAt: TestUsersTable.STORED_AT,
    codeState: PendingEmailChangeCodeState.Usable,
    codeExpiresAt: TestUsersTable.STORED_AT.plus({ minutes: 15 }),
};

AuthTestWiring.installIsolation();

describe("VerificationCodeStore.makeCode() — a code and the hash it is stored as", () =>
{
    test("makes eight characters of the code alphabet, ready to be mailed", async () =>
    {
        const fixture = await codeStoreFor();

        const { code } = await newCodeFrom(fixture);

        expect(VerificationCodeFormat.readTyped(code)).toBe(code);
    });

    test("hashes the code as a password is hashed, so a copy of the table cannot be worked back to the codes it holds", async () =>
    {
        const fixture = await codeStoreFor();

        const { code, codeHash } = await newCodeFrom(fixture);

        expect(fixture.wiring.hashes.hashCount).toBe(1);
        expect(await fixture.wiring.hashes.verify(code, codeHash)).toBe(true);
        expect(codeHash).not.toContain(code);
        expect(codeHash).not.toBe(createHash("sha512").update(code, "utf8").digest("hex"));
        expect(codeHash).not.toBe(createHash("sha256").update(code, "utf8").digest("hex"));
    });
});

describe("VerificationCodeStore.issue() — storing a code for the account's own address", () =>
{
    test("judges the gap among the user's codes for the purpose by the database's clock, leaving out a code whose email could not be sent", async () =>
    {
        const fixture = await codeStoreFor();
        const newCode = await newCodeFrom(fixture);

        await underLock(fixture, async (lockedUser) => await fixture.store.issue(lockedUser, VerificationCodePurpose.VerifyCurrentAddress, newCode, CODE_LIFETIME_MS, RESEND_AFTER_MS));

        const gapCheck = onlyStatementBeginning(fixture, `select exists (select "${CODES_TABLE}"`);

        expect(conditionsOf(gapCheck)).toBe(
            `"${CODES_TABLE}"."user_id" = $1 and "${CODES_TABLE}"."purpose" = any($2) and "${CODES_TABLE}"."send_failed_at" is null ` +
            `and "${CODES_TABLE}"."created_at" > (now() - $3::interval)`
        );
        expect(gapCheck.parameters).toEqual([1, [VerificationCodePurpose.VerifyCurrentAddress], "PT120S"]);
    });

    test("a code that has had its last wrong try, or has expired, still holds the gap: the gap asks nothing of its tries, its hash or its expiry", async () =>
    {
        const fixture = await codeStoreFor();
        const newCode = await newCodeFrom(fixture);

        await underLock(fixture, async (lockedUser) => await fixture.store.issue(lockedUser, VerificationCodePurpose.VerifyCurrentAddress, newCode, CODE_LIFETIME_MS, RESEND_AFTER_MS));

        const gapConditions = conditionsOf(onlyStatementBeginning(fixture, `select exists (select "${CODES_TABLE}"`));

        expect(gapConditions).not.toContain("failed_attempts");
        expect(gapConditions).not.toContain("code_hash");
        expect(gapConditions).not.toContain("expires_at");
    });

    test("inside the gap it stores nothing, so the person is not sent another code", async () =>
    {
        const fixture = await codeStoreFor();
        const newCode = await newCodeFrom(fixture);

        fixture.wiring.database.hold(CODES_TABLE, [{ id: "a-code-sent-a-minute-ago", user_id: 1 }]);

        const issued = await underLock(fixture, async (lockedUser) =>
            await fixture.store.issue(lockedUser, VerificationCodePurpose.VerifyCurrentAddress, newCode, CODE_LIFETIME_MS, RESEND_AFTER_MS)
        );

        expect(issued).toEqual({ outcome: "too-soon" });
        expect(fixture.wiring.database.writeStatements()).toEqual([]);
    });

    test("replaces the user's earlier codes for the purpose, and only those, before it stores the new one", async () =>
    {
        const fixture = await codeStoreFor();
        const newCode = await newCodeFrom(fixture);

        await underLock(fixture, async (lockedUser) => await fixture.store.issue(lockedUser, VerificationCodePurpose.VerifyCurrentAddress, newCode, CODE_LIFETIME_MS, RESEND_AFTER_MS));

        const [replacement, insert] = fixture.wiring.database.writeStatements();

        expect(replacement).toBe(`delete from "${CODES_TABLE}" where "${CODES_TABLE}"."user_id" = $1 and "${CODES_TABLE}"."purpose" = $2`);
        expect(onlyStatementBeginning(fixture, `delete from "${CODES_TABLE}"`).parameters).toEqual([1, VerificationCodePurpose.VerifyCurrentAddress]);
        expect(insert).toStartWith(`insert into "${CODES_TABLE}"`);
    });

    test("stores the code's hash and never the code, bound to the address the account has now", async () =>
    {
        const fixture = await codeStoreFor({ email: "ada@new.example.test" });
        const newCode = await newCodeFrom(fixture);

        await underLock(fixture, async (lockedUser) => await fixture.store.issue(lockedUser, VerificationCodePurpose.VerifyCurrentAddress, newCode, CODE_LIFETIME_MS, RESEND_AFTER_MS));

        const insert = onlyStatementBeginning(fixture, `insert into "${CODES_TABLE}"`);

        expect(insert.text).toContain('("id", "user_id", "purpose", "email", "code_hash", "expires_at")');
        expect(insert.parameters.slice(1, 5)).toEqual([1, VerificationCodePurpose.VerifyCurrentAddress, "ada@new.example.test", newCode.codeHash]);
        expect(insert.parameters.some((parameter) => String(parameter).includes(newCode.code))).toBe(false);
    });

    test("computes the code's expiry in the statement from the database's clock, and binds no time of the app's own", async () =>
    {
        const fixture = await codeStoreFor();
        const newCode = await newCodeFrom(fixture);

        await underLock(fixture, async (lockedUser) => await fixture.store.issue(lockedUser, VerificationCodePurpose.VerifyCurrentAddress, newCode, CODE_LIFETIME_MS, RESEND_AFTER_MS));

        const insert = onlyStatementBeginning(fixture, `insert into "${CODES_TABLE}"`);

        expect(insert.text).toContain("now() + $6::interval");
        expect(insert.parameters[5]).toBe("PT900S");
        expect(insert.parameters.some((parameter) => parameter instanceof Instant || parameter instanceof Date)).toBe(false);
    });
});

describe("VerificationCodeStore.checkTypedCode() — a typed code, checked under the lock", () =>
{
    test.each([
        ["is the locked user's", `"${CODES_TABLE}"."user_id" =`, 1],
        ["is for the purpose being checked, so a code made for one purpose is never taken for another", `"${CODES_TABLE}"."purpose" =`, VerificationCodePurpose.VerifyCurrentAddress],
        ["was mailed to the address the account has now, so a code for an address it moved away from no longer works", `"${CODES_TABLE}"."email" =`, "ada@new.example.test"],
        ["has had fewer wrong tries than the limit the call gives, so a lowered limit leaves a code with more tries unusable", `"${CODES_TABLE}"."failed_attempts" <`, 3],
    ])("only a code that %s is checked", async (_description, conditionText, expectedBoundValue) =>
    {
        const fixture = await codeStoreFor({ email: "ada@new.example.test" });

        await underLock(fixture, async (lockedUser) => await fixture.store.checkTypedCode(lockedUser, VerificationCodePurpose.VerifyCurrentAddress, "K7QM4XTP", 3));

        expect(boundValueAfter(onlyStatementBeginning(fixture, `select "${CODES_TABLE}"`), conditionText)).toEqual(expectedBoundValue);
    });

    test("only a code that has a hash and has not expired by the database's clock is checked, the newest first", async () =>
    {
        const fixture = await codeStoreFor();

        await underLock(fixture, async (lockedUser) => await fixture.store.checkTypedCode(lockedUser, VerificationCodePurpose.VerifyCurrentAddress, "K7QM4XTP", MAX_ATTEMPTS));

        const lookup = onlyStatementBeginning(fixture, `select "${CODES_TABLE}"`);

        expect(lookup.text).toContain(`"${CODES_TABLE}"."code_hash" is not null and "${CODES_TABLE}"."expires_at" > now()`);
        expect(lookup.text).toContain(`order by "${CODES_TABLE}"."created_at" desc limit $`);
    });

    test("with no code that still works, it answers no-usable-code, verifies no hash and writes nothing", async () =>
    {
        const fixture = await codeStoreFor();

        fixture.wiring.database.answerNoRowsToNextStatementContaining(`select "${CODES_TABLE}"`);

        const checked = await underLock(fixture, async (lockedUser) =>
            await fixture.store.checkTypedCode(lockedUser, VerificationCodePurpose.VerifyCurrentAddress, "K7QM4XTP", MAX_ATTEMPTS)
        );

        expect(checked).toEqual({ outcome: "no-usable-code" });
        expect(fixture.wiring.hashes.verificationCount).toBe(0);
        expect(fixture.wiring.database.writeStatements()).toEqual([]);
    });

    test("a code that matches is used up: its row is deleted by its id, so it works once", async () =>
    {
        const fixture = await codeStoreFor();

        fixture.wiring.database.hold(CODES_TABLE, [await heldCodeRow(fixture, "K7QM4XTP")]);

        const mark = fixture.wiring.database.statements().length;
        const checked = await underLock(fixture, async (lockedUser) =>
            await fixture.store.checkTypedCode(lockedUser, VerificationCodePurpose.VerifyCurrentAddress, "K7QM4XTP", MAX_ATTEMPTS)
        );

        expect(checked).toEqual({ outcome: "matched" });
        expect(statementsSince(fixture, mark).filter((statement) => /^(insert|update|delete)/.test(statement.text)).map((statement) => [statement.text, statement.parameters]))
            .toEqual([[`delete from "${CODES_TABLE}" where "${CODES_TABLE}"."id" = $1`, ["the-code-row"]]]);
    });

    test("a wrong code raises the count of wrong tries in one statement the database adds to, so guesses made at once cannot read one old count", async () =>
    {
        const fixture = await codeStoreFor();

        fixture.wiring.database.hold(CODES_TABLE, [await heldCodeRow(fixture, "K7QM4XTP")]);
        fixture.wiring.database.reshapeAnswerToNextStatementContaining(`update "${CODES_TABLE}"`, answerReturning([1]));

        await underLock(fixture, async (lockedUser) => await fixture.store.checkTypedCode(lockedUser, VerificationCodePurpose.VerifyCurrentAddress, "WRONG234", MAX_ATTEMPTS));

        const countRaise = onlyStatementBeginning(fixture, `update "${CODES_TABLE}"`);

        expect(countRaise.text).toStartWith(
            `update "${CODES_TABLE}" set "failed_attempts" = "${CODES_TABLE}"."failed_attempts" + 1 where "${CODES_TABLE}"."id" = $1 returning `
        );
        expect(countRaise.parameters).toEqual(["the-code-row"]);
    });

    test.each([
        ["a wrong try that leaves tries is answered mismatched", 4, "mismatched"],
        ["the wrong try that reaches the limit is answered exhausted", 5, "exhausted"],
    ] as const)("%s, and the code's row is kept, so it still holds the gap", async (_description, failedAttemptsAfter, expectedOutcome) =>
    {
        const fixture = await codeStoreFor();

        fixture.wiring.database.hold(CODES_TABLE, [await heldCodeRow(fixture, "K7QM4XTP")]);
        fixture.wiring.database.reshapeAnswerToNextStatementContaining(`update "${CODES_TABLE}"`, answerReturning([failedAttemptsAfter]));

        const checked = await underLock(fixture, async (lockedUser) =>
            await fixture.store.checkTypedCode(lockedUser, VerificationCodePurpose.VerifyCurrentAddress, "WRONG234", MAX_ATTEMPTS)
        );

        expect(checked).toEqual({ outcome: expectedOutcome });
        expect(fixture.wiring.database.writeStatements().filter((statementText) => statementText.startsWith("delete"))).toEqual([]);
    });

    test("a wrong try whose row the database no longer has is answered exhausted, never as a try left", async () =>
    {
        const fixture = await codeStoreFor();

        fixture.wiring.database.hold(CODES_TABLE, [await heldCodeRow(fixture, "K7QM4XTP")]);

        const checked = await underLock(fixture, async (lockedUser) =>
            await fixture.store.checkTypedCode(lockedUser, VerificationCodePurpose.VerifyCurrentAddress, "WRONG234", MAX_ATTEMPTS)
        );

        expect(checked).toEqual({ outcome: "exhausted" });
    });
});

describe("VerificationCodeStore — a code whose email could not be sent", () =>
{
    test("recordFailedSendOf() keeps the row with no code, no expiry and the time of the failure by the database's clock, so a page can say so", async () =>
    {
        const fixture = await codeStoreFor();

        await fixture.store.recordFailedSendOf("the-unsent-code");

        expect(fixture.wiring.database.statements().map((statement) => [statement.text, statement.parameters])).toEqual([[
            `update "${CODES_TABLE}" set "code_hash" = $1, "expires_at" = $2, "send_failed_at" = now() where "${CODES_TABLE}"."id" = $3`,
            [null, null, "the-unsent-code"],
        ]]);
    });
});

describe("VerificationCodeStore — a code for an address the account has since moved away from", () =>
{
    test("is refused as one that no longer works, saying a new code is needed, and nothing is verified", async () =>
    {
        // The account's address is now ada@new.example.test, and its code
        // was mailed to the old one: the check asks only for a code mailed
        // to the new address, which the database answers with none.
        const wiring = await AuthTestWiring.create({ heldUsers: [TestUsersTable.heldRow({ email: "ada@new.example.test", emailVerifiedAt: null })] });
        const user = await wiring.auth.findUserOrFail(1);

        wiring.database.answerNoRowsToNextStatementContaining(`select "${CODES_TABLE}"`);

        const refusal = await FailureCapture.rejection(async () => await EmailVerification.verify(user, "K7QM-4XTP"), InvalidVerificationCodeException);
        const lookup = wiring.database.statements().find((statement) => statement.text.startsWith(`select "${CODES_TABLE}"`));

        expect(refusal.needsNewCode).toBe(true);
        expect(refusal.message).toBe(InvalidVerificationCodeException.NEW_CODE_NEEDED_MESSAGE);
        expect(lookup === undefined ? null : boundValueAfter(lookup, `"${CODES_TABLE}"."email" =`)).toBe("ada@new.example.test");
        expect(wiring.database.writeStatements().filter((statementText) => statementText.startsWith('update "users"'))).toEqual([]);
    });
});

describe("VerificationCodeStore — the rows of a change of email address", () =>
{
    test("savePendingAddressChange() writes the change as one row: its purpose and the new address, with no code yet", async () =>
    {
        const fixture = await codeStoreFor();

        const saved = await underLock(fixture, async (lockedUser) => await fixture.store.savePendingAddressChange(lockedUser, "ada@new.example.test", RESEND_AFTER_MS));

        const insert = onlyStatementBeginning(fixture, `insert into "${CODES_TABLE}"`);

        expect(saved).toBe("saved");
        expect(insert.text).toContain('("id", "user_id", "purpose", "email") values ($1, $2, $3, $4)');
        expect(insert.parameters.slice(1)).toEqual([1, VerificationCodePurpose.ProveNewAddress, "ada@new.example.test"]);
    });

    test("savePendingAddressChange() replaces both a change that was waiting and the row a cancelled change left", async () =>
    {
        const fixture = await codeStoreFor();

        await underLock(fixture, async (lockedUser) => await fixture.store.savePendingAddressChange(lockedUser, "ada@new.example.test", RESEND_AFTER_MS));

        const replacement = onlyStatementBeginning(fixture, `delete from "${CODES_TABLE}"`);

        expect(replacement.text).toBe(`delete from "${CODES_TABLE}" where "${CODES_TABLE}"."user_id" = $1 and "${CODES_TABLE}"."purpose" = any($2)`);
        expect(replacement.parameters).toEqual([1, [VerificationCodePurpose.ProveNewAddress, VerificationCodePurpose.CancelledAddressChange]]);
    });

    test("savePendingAddressChange() inside the gap saves nothing, counting a waiting change and a cancelled one together", async () =>
    {
        const fixture = await codeStoreFor();

        fixture.wiring.database.hold(CODES_TABLE, [{ id: "a-cancelled-change", user_id: 1, purpose: VerificationCodePurpose.CancelledAddressChange }]);

        const saved = await underLock(fixture, async (lockedUser) => await fixture.store.savePendingAddressChange(lockedUser, "ada@new.example.test", RESEND_AFTER_MS));

        expect(saved).toBe("too-soon");
        expect(fixture.wiring.database.writeStatements()).toEqual([]);
        expect(onlyStatementBeginning(fixture, `select exists (select "${CODES_TABLE}"`).parameters[1])
            .toEqual([VerificationCodePurpose.ProveNewAddress, VerificationCodePurpose.CancelledAddressChange]);
    });

    test.each([
        ["is a change of address", `"${CODES_TABLE}"."purpose" = $`],
        ["still holds the address it is to, so a cancelled change is never given a code", `"${CODES_TABLE}"."email" is not null`],
        ["has no code yet, so a change already given its code is not given another", `"${CODES_TABLE}"."code_hash" is null`],
        ["has not had a send fail, so a second job for it gives it no code", `"${CODES_TABLE}"."send_failed_at" is null`],
    ])("issueAddressChangeCode() fills only a row that %s", async (_description, conditionText) =>
    {
        const fixture = await codeStoreFor();
        const newCode = await newCodeFrom(fixture);

        await underLock(fixture, async (lockedUser) => await fixture.store.issueAddressChangeCode(lockedUser, newCode, CODE_LIFETIME_MS, PENDING_EXPIRY_MS));

        expect(onlyStatementBeginning(fixture, `update "${CODES_TABLE}"`).text).toContain(conditionText);
    });

    test("issueAddressChangeCode() stores the code of a change as its hash, never the code, with its expiry computed by the database", async () =>
    {
        const fixture = await codeStoreFor();
        const newCode = await newCodeFrom(fixture);

        await underLock(fixture, async (lockedUser) => await fixture.store.issueAddressChangeCode(lockedUser, newCode, CODE_LIFETIME_MS, PENDING_EXPIRY_MS));

        const fill = onlyStatementBeginning(fixture, `update "${CODES_TABLE}"`);

        expect(fill.text).toStartWith(`update "${CODES_TABLE}" set "code_hash" = $1, "expires_at" = now() + $2::interval where `);
        expect(fill.parameters.slice(0, 2)).toEqual([newCode.codeHash, "PT900S"]);
        expect(fill.parameters.some((parameter) => String(parameter).includes(newCode.code))).toBe(false);
    });

    test("issueAddressChangeCode() answers the address the change is to, which the code is mailed to, read from the row it filled", async () =>
    {
        const fixture = await codeStoreFor();
        const newCode = await newCodeFrom(fixture);
        const expiresAt = TestUsersTable.STORED_AT.plus({ minutes: 15 });

        fixture.wiring.database.reshapeAnswerToNextStatementContaining(`update "${CODES_TABLE}"`, answerReturning(["the-change-row", "ada@new.example.test", expiresAt]));

        const issued = await underLock(fixture, async (lockedUser) => await fixture.store.issueAddressChangeCode(lockedUser, newCode, CODE_LIFETIME_MS, PENDING_EXPIRY_MS));

        expect(issued).toEqual({ outcome: "issued", codeId: "the-change-row", emailAddress: "ada@new.example.test", expiresAt: expiresAt });
    });

    test("renewAddressChange() puts a new row in the old one's place and never rewrites the old row, so the change's age and its tries start again", async () =>
    {
        const fixture = await codeStoreFor();

        await underLock(fixture, async (lockedUser) => await fixture.store.renewAddressChange(lockedUser, WAITING_CHANGE));

        const insert = onlyStatementBeginning(fixture, `insert into "${CODES_TABLE}"`);

        expect(fixture.wiring.database.writeStatements().map((statementText) => statementText.split(" where ")[0]?.split(" values ")[0])).toEqual([
            `delete from "${CODES_TABLE}"`,
            `insert into "${CODES_TABLE}" ("id", "user_id", "purpose", "email")`,
        ]);
        expect(insert.parameters[0]).not.toBe(WAITING_CHANGE.id);
        expect(insert.parameters.slice(1)).toEqual([1, VerificationCodePurpose.ProveNewAddress, WAITING_CHANGE.emailAddress]);
    });

    test("checkTypedCodeForNewAddress() leaves a matched change's row for the caller, and answers its id and the address it is to", async () =>
    {
        const fixture = await codeStoreFor();

        fixture.wiring.database.hold(CODES_TABLE, [await heldCodeRow(fixture, "K7QM4XTP", {
            id: "the-change-row",
            purpose: VerificationCodePurpose.ProveNewAddress,
            email: "ada@new.example.test",
        })]);

        const mark = fixture.wiring.database.statements().length;
        const checked = await underLock(fixture, async (lockedUser) =>
            await fixture.store.checkTypedCodeForNewAddress(lockedUser, "K7QM4XTP", MAX_ATTEMPTS, PENDING_EXPIRY_MS)
        );

        expect(checked).toEqual({ outcome: "matched", codeId: "the-change-row", emailAddress: "ada@new.example.test" });
        expect(statementsSince(fixture, mark).filter((statement) => /^(insert|update|delete)/.test(statement.text))).toEqual([]);
    });

    test.each([
        ["holds an address, so a cancelled change confirms nothing", `"${CODES_TABLE}"."email" is not null`],
        ["has been given its code, so a change still waiting for one confirms nothing", `"${CODES_TABLE}"."code_hash" is not null`],
        ["has not expired by the database's clock", `"${CODES_TABLE}"."expires_at" > now()`],
        ["has tries left", `"${CODES_TABLE}"."failed_attempts" < $`],
    ])("checkTypedCodeForNewAddress() checks only a change whose code %s", async (_description, conditionText) =>
    {
        const fixture = await codeStoreFor();

        await underLock(fixture, async (lockedUser) => await fixture.store.checkTypedCodeForNewAddress(lockedUser, "K7QM4XTP", MAX_ATTEMPTS, PENDING_EXPIRY_MS));

        expect(onlyStatementBeginning(fixture, `select "${CODES_TABLE}"`).text).toContain(conditionText);
    });

    test.each([
        [1, "mismatched"],
        [5, "exhausted"],
    ] as const)("checkTypedCodeForNewAddress() counts a wrong try in one statement, and with %i wrong tries of five answers %s", async (failedAttemptsAfter, expectedOutcome) =>
    {
        const fixture = await codeStoreFor();

        fixture.wiring.database.hold(CODES_TABLE, [await heldCodeRow(fixture, "K7QM4XTP", { id: "the-change-row", purpose: VerificationCodePurpose.ProveNewAddress })]);
        fixture.wiring.database.reshapeAnswerToNextStatementContaining(`update "${CODES_TABLE}"`, answerReturning([failedAttemptsAfter]));

        const checked = await underLock(fixture, async (lockedUser) =>
            await fixture.store.checkTypedCodeForNewAddress(lockedUser, "WRONG234", MAX_ATTEMPTS, PENDING_EXPIRY_MS)
        );

        expect(checked).toEqual({ outcome: expectedOutcome });
        expect(onlyStatementBeginning(fixture, `update "${CODES_TABLE}"`).text)
            .toContain(`set "failed_attempts" = "${CODES_TABLE}"."failed_attempts" + 1 where "${CODES_TABLE}"."id" = $1`);
    });

    test("cancelAddressChangeOf() keeps the change's row with no address and no code, so it confirms nothing and still holds the gap", async () =>
    {
        const fixture = await codeStoreFor();

        await fixture.store.cancelAddressChangeOf(1);

        expect(fixture.wiring.database.statements().map((statement) => [statement.text, statement.parameters])).toEqual([[
            `update "${CODES_TABLE}" set "purpose" = $1, "email" = $2, "code_hash" = $3, "expires_at" = $4 ` +
            `where "${CODES_TABLE}"."user_id" = $5 and "${CODES_TABLE}"."purpose" = $6`,
            [VerificationCodePurpose.CancelledAddressChange, null, null, null, 1, VerificationCodePurpose.ProveNewAddress],
        ]]);
    });

    test("deleteAddressChangeOf() deletes the waiting change alone, and leaves a code for the account's own address", async () =>
    {
        const fixture = await codeStoreFor();

        await fixture.store.deleteAddressChangeOf(1);

        expect(fixture.wiring.database.statements().map((statement) => [statement.text, statement.parameters])).toEqual([[
            `delete from "${CODES_TABLE}" where "${CODES_TABLE}"."user_id" = $1 and "${CODES_TABLE}"."purpose" = $2`,
            [1, VerificationCodePurpose.ProveNewAddress],
        ]]);
    });

    test("deleteEveryCodeOf() deletes every code of the user, whatever its purpose", async () =>
    {
        const fixture = await codeStoreFor();

        await fixture.store.deleteEveryCodeOf(1);

        expect(fixture.wiring.database.statements().map((statement) => [statement.text, statement.parameters])).toEqual([[
            `delete from "${CODES_TABLE}" where "${CODES_TABLE}"."user_id" = $1`,
            [1],
        ]]);
    });
});

describe("VerificationCodeStore — a change kept past auth.emailChange.pendingExpiry, before any prune has run", () =>
{
    /** The condition every read of a change adds: asked for less than `pendingExpiry` ago, by the database's clock. */
    const KEPT_TOO_LONG_CONDITION = `"${CODES_TABLE}"."created_at" > (now() -`;

    test("findWaitingAddressChange() reads a change asked for longer ago than the setting as none, whether or not its row has been pruned", async () =>
    {
        const fixture = await codeStoreFor();

        fixture.wiring.database.answerNoRowsToNextStatementContaining(`select "${CODES_TABLE}"`);

        expect(await fixture.store.findWaitingAddressChange(1, PENDING_EXPIRY_MS, MAX_ATTEMPTS)).toBeNull();
        expect(boundValueAfter(onlyStatementBeginning(fixture, `select "${CODES_TABLE}"`), KEPT_TOO_LONG_CONDITION)).toBe("PT172800S");
    });

    test("checkTypedCodeForNewAddress() confirms nothing with the code of a change kept too long, though the code itself has not expired", async () =>
    {
        const fixture = await codeStoreFor();

        await underLock(fixture, async (lockedUser) => await fixture.store.checkTypedCodeForNewAddress(lockedUser, "K7QM4XTP", MAX_ATTEMPTS, PENDING_EXPIRY_MS));

        const lookup = onlyStatementBeginning(fixture, `select "${CODES_TABLE}"`);

        expect(lookup.text).toContain(`"${CODES_TABLE}"."expires_at" > now()`);
        expect(boundValueAfter(lookup, KEPT_TOO_LONG_CONDITION)).toBe("PT172800S");
    });

    test("issueAddressChangeCode() gives a change kept too long no code, and answers no-change-waiting when it filled no row", async () =>
    {
        const fixture = await codeStoreFor();
        const newCode = await newCodeFrom(fixture);

        const issued = await underLock(fixture, async (lockedUser) => await fixture.store.issueAddressChangeCode(lockedUser, newCode, CODE_LIFETIME_MS, PENDING_EXPIRY_MS));

        expect(issued).toEqual({ outcome: "no-change-waiting" });
        expect(boundValueAfter(onlyStatementBeginning(fixture, `update "${CODES_TABLE}"`), KEPT_TOO_LONG_CONDITION)).toBe("PT172800S");
    });
});

describe("VerificationCodeStore — a table the database does not have", () =>
{
    test.each([
        ["checking a typed code", async (fixture: CodeStoreFixture) => await underLock(fixture, async (lockedUser) =>
            await fixture.store.checkTypedCode(lockedUser, VerificationCodePurpose.VerifyCurrentAddress, "K7QM4XTP", MAX_ATTEMPTS))],
        ["judging the gap", async (fixture: CodeStoreFixture) => await fixture.store.wasIssuedWithin(1, VerificationCodePurpose.VerifyCurrentAddress, RESEND_AFTER_MS)],
        ["cancelling a change of address", async (fixture: CodeStoreFixture) => await fixture.store.cancelAddressChangeOf(1)],
        ["deleting a user's codes", async (fixture: CodeStoreFixture) => await fixture.store.deleteEveryCodeOf(1)],
    ])("%s is refused with AuthTableMissingError naming the table", async (_description, work) =>
    {
        const fixture = await codeStoreFor();

        fixture.wiring.database.failNextStatementContaining(
            `"${CODES_TABLE}"`,
            new QueryExecutionError(`relation "${CODES_TABLE}" does not exist`, { sqlState: "42P01", sql: "the statement", parameterCount: 0 })
        );

        const refusal = await FailureCapture.rejection(async () => await work(fixture), AuthTableMissingError);

        expect(refusal.tableName).toBe(CODES_TABLE);
    });
});
