import { describe, expect, test } from "bun:test";
import { readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { AuthMailKind } from "#voltis/modules/Auth/Enums/AuthMailKind";
import { AuthTransactionRefusal } from "#voltis/modules/Auth/Enums/AuthTransactionRefusal";
import { ImpersonationRefusal } from "#voltis/modules/Auth/Enums/ImpersonationRefusal";
import { AuthAlreadyConfiguredError } from "#voltis/modules/Auth/Errors/AuthAlreadyConfiguredError";
import { AuthConfigInvalidError } from "#voltis/modules/Auth/Errors/AuthConfigInvalidError";
import { AuthConfigMissingError } from "#voltis/modules/Auth/Errors/AuthConfigMissingError";
import { AuthConfiguredTooLateError } from "#voltis/modules/Auth/Errors/AuthConfiguredTooLateError";
import { AuthError } from "#voltis/modules/Auth/Errors/AuthError";
import { AuthFrameworkModuleMissingError } from "#voltis/modules/Auth/Errors/AuthFrameworkModuleMissingError";
import { AuthInTransactionError } from "#voltis/modules/Auth/Errors/AuthInTransactionError";
import { AuthMailClassError } from "#voltis/modules/Auth/Errors/AuthMailClassError";
import { AuthMailNotConfiguredError } from "#voltis/modules/Auth/Errors/AuthMailNotConfiguredError";
import { AuthMailNotSentError } from "#voltis/modules/Auth/Errors/AuthMailNotSentError";
import { AuthMailRequestError } from "#voltis/modules/Auth/Errors/AuthMailRequestError";
import { AuthNotConfiguredError } from "#voltis/modules/Auth/Errors/AuthNotConfiguredError";
import { AuthNotStartedError } from "#voltis/modules/Auth/Errors/AuthNotStartedError";
import { AuthTableMismatchError } from "#voltis/modules/Auth/Errors/AuthTableMismatchError";
import { AuthTableMissingError } from "#voltis/modules/Auth/Errors/AuthTableMissingError";
import { AuthUsersTableError } from "#voltis/modules/Auth/Errors/AuthUsersTableError";
import { ImpersonationRuleMissingError } from "#voltis/modules/Auth/Errors/ImpersonationRuleMissingError";
import { InvalidAuthOptionError } from "#voltis/modules/Auth/Errors/InvalidAuthOptionError";
import { InvalidNewUserError } from "#voltis/modules/Auth/Errors/InvalidNewUserError";
import { NotImpersonatingError } from "#voltis/modules/Auth/Errors/NotImpersonatingError";
import { ReservedUserColumnError } from "#voltis/modules/Auth/Errors/ReservedUserColumnError";
import { UnknownUserColumnError } from "#voltis/modules/Auth/Errors/UnknownUserColumnError";
import { UnusableEmailAddressError } from "#voltis/modules/Auth/Errors/UnusableEmailAddressError";
import { UnusablePasswordError } from "#voltis/modules/Auth/Errors/UnusablePasswordError";
import { UserInsertSkippedError } from "#voltis/modules/Auth/Errors/UserInsertSkippedError";
import { UserNotFoundError } from "#voltis/modules/Auth/Errors/UserNotFoundError";
import { AlreadyAuthenticatedException } from "#voltis/modules/Auth/Exceptions/AlreadyAuthenticatedException";
import { EmailTakenException } from "#voltis/modules/Auth/Exceptions/EmailTakenException";
import { EmailUnchangedException } from "#voltis/modules/Auth/Exceptions/EmailUnchangedException";
import { EmailUnverifiedException } from "#voltis/modules/Auth/Exceptions/EmailUnverifiedException";
import { ImpersonationActiveException } from "#voltis/modules/Auth/Exceptions/ImpersonationActiveException";
import { ImpersonationEndedException } from "#voltis/modules/Auth/Exceptions/ImpersonationEndedException";
import { ImpersonationReadOnlyException } from "#voltis/modules/Auth/Exceptions/ImpersonationReadOnlyException";
import { ImpersonationRefusedException } from "#voltis/modules/Auth/Exceptions/ImpersonationRefusedException";
import { IncorrectPasswordException } from "#voltis/modules/Auth/Exceptions/IncorrectPasswordException";
import { InvalidCredentialsException } from "#voltis/modules/Auth/Exceptions/InvalidCredentialsException";
import { InvalidMagicLinkException } from "#voltis/modules/Auth/Exceptions/InvalidMagicLinkException";
import { InvalidResetLinkException } from "#voltis/modules/Auth/Exceptions/InvalidResetLinkException";
import { InvalidVerificationCodeException } from "#voltis/modules/Auth/Exceptions/InvalidVerificationCodeException";
import { RecordNotFoundError } from "#voltis/modules/Database/Errors/RecordNotFoundError";
import { HttpException } from "#voltis/modules/Http/Exceptions/HttpException";
import { TestTableInspections } from "#voltis/modules/Testing/Internal/Database/TestTableInspections";
import { ValidationException } from "#voltis/modules/Validation/Exceptions/ValidationException";

/**
 * Every class in the Auth module's `Errors/` and `Exceptions/` folders,
 * as a catalogue. An application's handler catches the family by
 * `AuthError`, a script reads a refusal by its code, and a built app
 * reads a class's name from its `displayName`, so a code that changed, a
 * class that left its family, or a name that a minifier would mangle
 * changes behaviour with no compile error. Each error is also built with
 * a secret in reach of its message, the way a caller could hand it one,
 * to pin that no message repeats a password, a token or a link. The
 * scans of both folders fail on a class added without a row here.
 */

const CAUSE = new Error("the cause");

/** Text standing in for a secret a caller could have in hand: a password, a link's token, a link. */
const SECRET = "SECRET-TOKEN-uY2q";

/** One error of the module, built with a cause, and the code it carries. */
type ErrorRow = readonly [fileName: string, error: AuthError, code: string];

const ERRORS: readonly ErrorRow[] = [
    ["AuthAlreadyConfiguredError", new AuthAlreadyConfiguredError({ cause: CAUSE }), "auth-already-configured"],
    ["AuthConfigInvalidError", new AuthConfigInvalidError("auth.pages.home", "must be a path.", { cause: CAUSE }), "auth-config-invalid"],
    ["AuthConfigMissingError", new AuthConfigMissingError("auth.pages", { cause: CAUSE }), "auth-config-missing"],
    ["AuthConfiguredTooLateError", new AuthConfiguredTooLateError({ cause: CAUSE }), "auth-configured-too-late"],
    ["AuthFrameworkModuleMissingError", new AuthFrameworkModuleMissingError("Mail", "Auth sends its emails through the Mail module", { cause: CAUSE }), "auth-framework-module-missing"],
    ["AuthInTransactionError", new AuthInTransactionError("Auth.createUser()", AuthTransactionRefusal.InsideTransaction, { cause: CAUSE }), "auth-in-transaction"],
    ["AuthMailClassError", new AuthMailClassError("passwordReset", "it is not a mail class.", { cause: CAUSE }), "auth-mail-class"],
    ["AuthMailNotConfiguredError", new AuthMailNotConfiguredError("Passwords.sendResetLink()", AuthMailKind.PasswordReset, "passwordReset", "PasswordResetMail", { cause: CAUSE }), "auth-mail-not-configured"],
    ["AuthMailNotSentError", new AuthMailNotSentError(AuthMailKind.PasswordReset, CAUSE), "auth-mail-not-sent"],
    ["AuthMailRequestError", new AuthMailRequestError("kind", "is not one of auth's emails.", { cause: CAUSE }), "auth-mail-request-invalid"],
    ["AuthNotConfiguredError", new AuthNotConfiguredError("Auth.findUser()", { cause: CAUSE }), "auth-not-configured"],
    ["AuthNotStartedError", new AuthNotStartedError("context.user", { cause: CAUSE }), "auth-not-started"],
    ["AuthTableMismatchError", new AuthTableMismatchError("resetTokens", TestTableInspections.mismatched("reset_tokens", ["token_hash"]), null, { cause: CAUSE }), "auth-table-mismatch"],
    ["AuthTableMissingError", new AuthTableMissingError("reset_tokens", { cause: CAUSE }), "auth-table-missing"],
    ["AuthUsersTableError", new AuthUsersTableError("email", "its 'email' column must be unique by itself.", { cause: CAUSE }), "auth-users-table"],
    ["ImpersonationRuleMissingError", new ImpersonationRuleMissingError({ cause: CAUSE }), "auth-impersonation-rule-missing"],
    ["InvalidAuthOptionError", new InvalidAuthOptionError("Auth.deleteUser()", "hardDelete", "must be true or false.", { cause: CAUSE }), "auth-invalid-option"],
    ["InvalidNewUserError", new InvalidNewUserError("password", "`password` must be well-formed text.", { cause: CAUSE }), "auth-invalid-new-user"],
    ["NotImpersonatingError", new NotImpersonatingError({ cause: CAUSE }), "auth-not-impersonating"],
    ["ReservedUserColumnError", new ReservedUserColumnError("passwordHash", { cause: CAUSE }), "auth-reserved-user-column"],
    ["UnknownUserColumnError", new UnknownUserColumnError("isAdmin", { cause: CAUSE }), "auth-unknown-user-column"],
    ["UnusableEmailAddressError", new UnusableEmailAddressError("Auth.changeEmail()", { cause: CAUSE }), "auth-unusable-email-address"],
    ["UnusablePasswordError", new UnusablePasswordError("Passwords.set()", { cause: CAUSE }), "auth-unusable-password"],
    ["UserInsertSkippedError", new UserInsertSkippedError({ cause: CAUSE }), "auth-user-insert-skipped"],
];

/** One exception, how the HTTP layer answers it, and the field a failed check names when it is one. */
type ExceptionRow = readonly [
    fileName: string,
    exception: HttpException | ValidationException,
    status: number,
    code: string,
    field: string | null,
];

const EXCEPTIONS: readonly ExceptionRow[] = [
    ["AlreadyAuthenticatedException", new AlreadyAuthenticatedException({ cause: CAUSE }), 403, "already_authenticated", null],
    ["EmailUnverifiedException", new EmailUnverifiedException({ cause: CAUSE }), 403, "email_unverified", null],
    ["ImpersonationActiveException", new ImpersonationActiveException({ cause: CAUSE }), 403, "impersonating", null],
    ["ImpersonationEndedException", new ImpersonationEndedException({ cause: CAUSE }), 403, "impersonation_ended", null],
    ["ImpersonationReadOnlyException", new ImpersonationReadOnlyException({ cause: CAUSE }), 403, "impersonation_read_only", null],
    ["ImpersonationRefusedException", new ImpersonationRefusedException(ImpersonationRefusal.Rule, { cause: CAUSE }), 403, "impersonation_refused", null],
    ["EmailTakenException", new EmailTakenException({ cause: CAUSE }), 422, "validation_failed", "email"],
    ["EmailUnchangedException", new EmailUnchangedException({ cause: CAUSE }), 422, "validation_failed", "email"],
    ["IncorrectPasswordException", new IncorrectPasswordException({ cause: CAUSE }), 422, "validation_failed", "currentPassword"],
    ["InvalidCredentialsException", new InvalidCredentialsException({ cause: CAUSE }), 422, "validation_failed", "email"],
    ["InvalidMagicLinkException", new InvalidMagicLinkException({ cause: CAUSE }), 422, "validation_failed", "token"],
    ["InvalidResetLinkException", new InvalidResetLinkException({ cause: CAUSE }), 422, "validation_failed", "token"],
    ["InvalidVerificationCodeException", new InvalidVerificationCodeException(false, { cause: CAUSE }), 422, "validation_failed", "code"],
];

function filesIn(folderName: string, fileSuffix: string): readonly string[]
{
    return readdirSync(fileURLToPath(new URL(`../../${folderName}/`, import.meta.url)))
        .filter((fileName) => fileName.endsWith(".ts"))
        .map((fileName) => fileName.slice(0, -".ts".length))
        .filter((className) => className.endsWith(fileSuffix));
}

function displayNameOf(thrown: Error): unknown
{
    return (thrown.constructor as unknown as { readonly displayName?: unknown }).displayName;
}

describe("the Auth module's errors", () =>
{
    test("every error in Auth/Errors/ has a row in the catalogue, and the folder holds nothing but errors and their base", () =>
    {
        const everyFile = readdirSync(fileURLToPath(new URL("../../Errors/", import.meta.url)));

        // UserNotFoundError belongs to the Database module's family, and
        // has a case of its own below.
        const authErrorFiles = filesIn("Errors", "Error").filter((fileName) => fileName !== "AuthError" && fileName !== "UserNotFoundError");

        expect(authErrorFiles.toSorted()).toEqual(ERRORS.map(([fileName]) => fileName).toSorted());
        expect(everyFile.filter((fileName) => fileName.endsWith("Error.ts") === false)).toEqual([]);
    });

    test.each(ERRORS)("%s extends AuthError, with its code, a displayName and a name that match its file, and its cause", (fileName, error, code) =>
    {
        expect(error).toBeInstanceOf(AuthError);
        expect(error.code).toBe(code);
        expect(displayNameOf(error)).toBe(fileName);
        expect(Object.hasOwn(error.constructor, "displayName")).toBe(true);
        expect(error.name).toBe(fileName);
        expect(error.cause).toBe(CAUSE);
    });

    test("every code is unique and begins auth-, so a script tells each refusal apart", () =>
    {
        const codes = ERRORS.map(([, , code]) => code);

        expect(new Set(codes).size).toBe(codes.length);
        expect(codes.every((code) => code.startsWith("auth-"))).toBe(true);
    });

    test("an error built with no cause has none", () =>
    {
        expect(new AuthNotConfiguredError("Auth.findUser()").cause).toBeUndefined();
        expect(new AuthUsersTableError(null, "it is not a table.").cause).toBeUndefined();
    });

    test("the family's base is abstract in use and has a displayName of its own, so a handler mapped to it reads as AuthError in a built app", () =>
    {
        expect(AuthError.displayName).toBe("AuthError");
        expect(Object.hasOwn(AuthError, "displayName")).toBe(true);
    });

    test("UserNotFoundError is a RecordNotFoundError, so the default handler's 404 covers it, and names the statement, not the id it looked for", () =>
    {
        const notFound = new UserNotFoundError('select * from "users" where "users"."id" = $1', { cause: CAUSE });

        expect(notFound).toBeInstanceOf(RecordNotFoundError);
        expect([displayNameOf(notFound), notFound.name, notFound.cause]).toEqual(["UserNotFoundError", "UserNotFoundError", CAUSE]);
        expect(notFound.message).toContain("Use Auth.findUser(), which answers null");
        expect(notFound.message).not.toContain("first()");
    });
});

describe("the Auth module's errors — no secret reaches a message", () =>
{
    test("a key that is not written like a column's name is never repeated, since it may hold what a visitor typed", () =>
    {
        const refusal = new UnknownUserColumnError(`password ${SECRET}`);

        expect(refusal.key).toBeNull();
        expect(refusal.message).not.toContain(SECRET);
    });

    test.each(["passwordHash", "id", "emailVerifiedAt", "sessionsInvalidatedStamp"] as const)("a reserved column %s is named by the column alone, with advice and no value", (columnName) =>
    {
        expect(new ReservedUserColumnError(columnName).message).toStartWith(`Auth.createUser() was given '${columnName}', a column only the framework sets. `);
    });

    test.each(Object.values(AuthMailKind))("the %s email that could not be sent says what was taken back and carries the mailer's message, and no link, token or code of its own", (mailKind) =>
    {
        const notSent = new AuthMailNotSentError(mailKind, new Error("connect ECONNREFUSED 127.0.0.1:2525"));

        expect(notSent.message).toStartWith(`The ${mailKind} email could not be sent, so `);
        expect(notSent.message).toEndWith(": connect ECONNREFUSED 127.0.0.1:2525");
        expect(notSent.message).not.toMatch(/token=|https?:\/\//u);
        expect(notSent.mailKind).toBe(mailKind);
    });

    test("the errors whose constructor takes no value of a caller's carry a fixed message, so nothing a caller holds can reach them", () =>
    {
        const fixedMessages = [
            new AuthAlreadyConfiguredError(),
            new AuthConfiguredTooLateError(),
            new ImpersonationRuleMissingError(),
            new NotImpersonatingError(),
            new UserInsertSkippedError(),
        ].map((error) => error.message);

        expect(fixedMessages.every((message) => message.length > 40)).toBe(true);
        expect(new UserInsertSkippedError().message).not.toContain("@");
    });

    test.each(Object.values(AuthTransactionRefusal))("the %s refusal of a call inside a transaction has a message of its own that names the call", (refusal) =>
    {
        const refused = new AuthInTransactionError("Passwords.reset()", refusal);

        expect(refused.refusal).toBe(refusal);
        expect(refused.message).toStartWith("Passwords.reset() was called");
    });

    test("each transaction refusal's message differs from the others, so a log says which case it was", () =>
    {
        const messages = Object.values(AuthTransactionRefusal).map((refusal) => new AuthInTransactionError("Auth.createUser()", refusal).message);

        expect(new Set(messages).size).toBe(messages.length);
    });
});

describe("the Auth module's exceptions", () =>
{
    test("every exception in Auth/Exceptions/ has a row in the catalogue, and the folder holds nothing but exceptions", () =>
    {
        const everyFile = readdirSync(fileURLToPath(new URL("../../Exceptions/", import.meta.url)));

        expect(filesIn("Exceptions", "Exception").toSorted()).toEqual(EXCEPTIONS.map(([fileName]) => fileName).toSorted());
        expect(everyFile.filter((fileName) => fileName.endsWith("Exception.ts") === false)).toEqual([]);
    });

    test.each(EXCEPTIONS)("%s has a displayName and a name that match its file, its cause, and the code a client reads", (fileName, exception, _status, code) =>
    {
        expect(displayNameOf(exception)).toBe(fileName);
        expect(Object.hasOwn(exception.constructor, "displayName")).toBe(true);
        expect(exception.name).toBe(fileName);
        expect(exception.cause).toBe(CAUSE);
        expect(exception.code).toBe(code);
    });

    test.each(EXCEPTIONS.filter(([, , status]) => status === 403))("%s is an HttpException answered with a 403, and tells the client nothing but the refusal", (_fileName, exception, status) =>
    {
        expect(exception).toBeInstanceOf(HttpException);
        expect(Number((exception as HttpException).statusCode)).toBe(status);
        expect((exception as HttpException).clientMessage).toBe(exception.message);
    });

    test.each(EXCEPTIONS.filter(([, , status]) => status === 422))("%s is a failed check of one field, answered as any failed validation is", (_fileName, exception, _status, _code, field) =>
    {
        expect(exception).toBeInstanceOf(ValidationException);
        expect(Object.keys((exception as ValidationException).errors)).toEqual([String(field)]);
        expect((exception as ValidationException).errors[field as string]).toEqual([exception.message]);
    });

    test("a failed sign-in has one message whatever went wrong, so the answer never says which addresses have accounts", () =>
    {
        expect(new InvalidCredentialsException().message).toBe("The email address or password is incorrect.");
        expect(InvalidCredentialsException.MESSAGE).toBe(new InvalidCredentialsException().message);
    });

    test("an unusable reset link and magic link each have one message, which says nothing of which check failed", () =>
    {
        expect(new InvalidResetLinkException().message).toBe("This link is no longer valid. Ask for a new one.");
        expect(new InvalidMagicLinkException().message).toBe("This sign-in link is no longer valid. Ask for a new one.");
    });

    test("a wrong code and a code that no longer works are told apart, since only the account's own user sees the answer", () =>
    {
        const wrong = new InvalidVerificationCodeException(false);
        const used = new InvalidVerificationCodeException(true);

        expect([wrong.needsNewCode, wrong.message]).toEqual([false, InvalidVerificationCodeException.WRONG_CODE_MESSAGE]);
        expect([used.needsNewCode, used.message]).toEqual([true, InvalidVerificationCodeException.NEW_CODE_NEEDED_MESSAGE]);
    });

    test.each(Object.values(ImpersonationRefusal))("signing in as another user refused for %s says why in a message of its own", (refusal) =>
    {
        const refused = new ImpersonationRefusedException(refusal);

        expect(refused.refusal).toBe(refusal);
        expect(refused.message.length).toBeGreaterThan(10);
    });

    test("an exception built with no cause has none", () =>
    {
        expect(new AlreadyAuthenticatedException().cause).toBeUndefined();
        expect(new EmailTakenException().cause).toBeUndefined();
    });
});
