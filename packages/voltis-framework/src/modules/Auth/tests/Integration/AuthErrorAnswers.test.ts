import { describe, expect, test } from "bun:test";

import { LogValueNormaliser } from "#voltis/modules/Logging/Formatters/LogValueNormaliser";
import { AuthMailKind } from "#voltis/modules/Auth/Enums/AuthMailKind";
import { AuthTransactionRefusal } from "#voltis/modules/Auth/Enums/AuthTransactionRefusal";
import { ImpersonationRefusal } from "#voltis/modules/Auth/Enums/ImpersonationRefusal";
import { AuthConfigInvalidError } from "#voltis/modules/Auth/Errors/AuthConfigInvalidError";
import type { AuthError } from "#voltis/modules/Auth/Errors/AuthError";
import { AuthFrameworkModuleMissingError } from "#voltis/modules/Auth/Errors/AuthFrameworkModuleMissingError";
import { AuthInTransactionError } from "#voltis/modules/Auth/Errors/AuthInTransactionError";
import { AuthMailNotConfiguredError } from "#voltis/modules/Auth/Errors/AuthMailNotConfiguredError";
import { AuthMailNotSentError } from "#voltis/modules/Auth/Errors/AuthMailNotSentError";
import { AuthNotConfiguredError } from "#voltis/modules/Auth/Errors/AuthNotConfiguredError";
import { AuthNotStartedError } from "#voltis/modules/Auth/Errors/AuthNotStartedError";
import { AuthTableMissingError } from "#voltis/modules/Auth/Errors/AuthTableMissingError";
import { ImpersonationRuleMissingError } from "#voltis/modules/Auth/Errors/ImpersonationRuleMissingError";
import { InvalidAuthOptionError } from "#voltis/modules/Auth/Errors/InvalidAuthOptionError";
import { InvalidNewUserError } from "#voltis/modules/Auth/Errors/InvalidNewUserError";
import { NotImpersonatingError } from "#voltis/modules/Auth/Errors/NotImpersonatingError";
import { ReservedUserColumnError } from "#voltis/modules/Auth/Errors/ReservedUserColumnError";
import { UnknownUserColumnError } from "#voltis/modules/Auth/Errors/UnknownUserColumnError";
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
import type { HttpException } from "#voltis/modules/Http/Exceptions/HttpException";
import type { ValidationException } from "#voltis/modules/Validation/Exceptions/ValidationException";
import { AuthTestWiring } from "#voltis/modules/Testing/Internal/Auth/AuthTestWiring";
import type { SignedInClient } from "#voltis/modules/Testing/Internal/Auth/SignedInClient";
import { errorsCapturedBy } from "#voltis/modules/Testing/Internal/Logging/LoggingTestHelpers";

/**
 * How the default HTTP handler answers each of the Auth module's
 * refusals, as *Errors, and how each is answered* says: a refusal of
 * what the visitor did is a `403` with its code and its message, or a
 * failed check of one field as any failed validation is, a `422` for a
 * script and a redirect back for a browser's form; a fault in how the
 * app is set up or called is a `500` that tells the client nothing; a
 * user who is not there is a `404`. Each is driven through a route of
 * the web group, as JSON and as HTML, and every body is read for what it
 * must never hold: the server's own message, a class, a setting, a
 * statement or an address.
 */

AuthTestWiring.installIsolation();

/** One refusal of what a visitor did, answered `403`, with its code and what the client is told. */
const FORBIDDEN_EXCEPTIONS: readonly (readonly [string, () => HttpException, string])[] = [
    ["AlreadyAuthenticatedException", () => new AlreadyAuthenticatedException(), "already_authenticated"],
    ["EmailUnverifiedException", () => new EmailUnverifiedException(), "email_unverified"],
    ["ImpersonationActiveException", () => new ImpersonationActiveException(), "impersonating"],
    ["ImpersonationEndedException", () => new ImpersonationEndedException(), "impersonation_ended"],
    ["ImpersonationReadOnlyException", () => new ImpersonationReadOnlyException(), "impersonation_read_only"],
    ["ImpersonationRefusedException for the rule", () => new ImpersonationRefusedException(ImpersonationRefusal.Rule), "impersonation_refused"],
    ["ImpersonationRefusedException for one's own account", () => new ImpersonationRefusedException(ImpersonationRefusal.OwnAccount), "impersonation_refused"],
    ["ImpersonationRefusedException while already signed in as another", () => new ImpersonationRefusedException(ImpersonationRefusal.AlreadyImpersonating), "impersonation_refused"],
];

/** One failed check of a field, answered as any failed validation is, with the field it names. */
const FAILED_CHECKS: readonly (readonly [string, () => ValidationException, string])[] = [
    ["InvalidCredentialsException", () => new InvalidCredentialsException(), "email"],
    ["EmailTakenException", () => new EmailTakenException(), "email"],
    ["EmailUnchangedException", () => new EmailUnchangedException(), "email"],
    ["IncorrectPasswordException", () => new IncorrectPasswordException(), "currentPassword"],
    ["InvalidResetLinkException", () => new InvalidResetLinkException(), "token"],
    ["InvalidMagicLinkException", () => new InvalidMagicLinkException(), "token"],
    ["InvalidVerificationCodeException for a wrong code", () => new InvalidVerificationCodeException(false), "code"],
    ["InvalidVerificationCodeException for a used-up code", () => new InvalidVerificationCodeException(true), "code"],
];

/**
 * One fault in how the app is set up or called, answered `500`, with a
 * piece of its own message that names something about the server and
 * must never reach the client.
 */
const SERVER_FAULTS: readonly (readonly [string, () => AuthError, string])[] = [
    ["AuthNotConfiguredError", () => new AuthNotConfiguredError("Auth.findUser()"), "Auth.configure"],
    ["AuthNotStartedError", () => new AuthNotStartedError("context.user"), "LoadAuthenticatedUserMiddleware"],
    ["AuthConfigInvalidError", () => new AuthConfigInvalidError("auth.mail.queued", "is true, and this app has no Queue module."), "auth.mail.queued"],
    ["AuthFrameworkModuleMissingError", () => new AuthFrameworkModuleMissingError("Mail", "Auth sends its emails through the Mail module"), "Mail module"],
    ["AuthInTransactionError", () => new AuthInTransactionError("context.auth.authenticate()", AuthTransactionRefusal.InsideTransaction), "transaction"],
    ["AuthMailNotConfiguredError", () => new AuthMailNotConfiguredError("Passwords.sendResetLink()", AuthMailKind.PasswordReset, "passwordReset", "PasswordResetMail"), "PasswordResetMail"],
    ["AuthMailNotSentError", () => new AuthMailNotSentError(AuthMailKind.PasswordReset, new Error("connect ECONNREFUSED 10.0.0.9:587")), "ECONNREFUSED"],
    ["AuthTableMissingError", () => new AuthTableMissingError("reset_tokens"), "reset_tokens"],
    ["ImpersonationRuleMissingError", () => new ImpersonationRuleMissingError(), "allowImpersonationWhen"],
    ["InvalidAuthOptionError", () => new InvalidAuthOptionError("Auth.deleteUser()", "hardDelete", "must be true or false."), "hardDelete"],
    ["InvalidNewUserError", () => new InvalidNewUserError("email", "`email` must be an email address."), "createUser"],
    ["NotImpersonatingError", () => new NotImpersonatingError(), "stopImpersonating"],
    ["ReservedUserColumnError", () => new ReservedUserColumnError("passwordHash"), "passwordHash"],
    ["UnknownUserColumnError", () => new UnknownUserColumnError("isAdmin"), "isAdmin"],
    ["UnusablePasswordError", () => new UnusablePasswordError("Passwords.set()"), "Passwords.set()"],
    ["UserInsertSkippedError", () => new UserInsertSkippedError(), "BEFORE INSERT trigger"],
];

/** A wiring with a route of the web group at `path`, for each method, that throws what `makeThrown` makes. */
async function wiringThrowing(makeThrown: () => Error): Promise<SignedInClient>
{
    const wiring = await AuthTestWiring.create();

    wiring.webRoute("GET", "/refused", () =>
    {
        throw makeThrown();
    });
    wiring.webRoute("POST", "/refused", () =>
    {
        throw makeThrown();
    });

    return wiring.client();
}

async function answerTo(client: SignedInClient, method: string, accept: string): Promise<{ readonly status: number; readonly contentType: string; readonly location: string | null; readonly body: string }>
{
    const sent = await client.send(method, "/refused", { headers: { Accept: accept } });

    return {
        status: sent.response.status,
        contentType: sent.response.headers.get("Content-Type") ?? "",
        location: sent.response.headers.get("Location"),
        body: await sent.response.text(),
    };
}

describe("the Auth module's refusals of what a visitor did — 403", () =>
{
    test.each(FORBIDDEN_EXCEPTIONS)("%s is answered to a script with a 403 whose body is its code and its message, and nothing else", async (_label, makeThrown, code) =>
    {
        const answer = await answerTo(await wiringThrowing(makeThrown), "POST", "application/json");

        expect(answer.status).toBe(403);
        expect(JSON.parse(answer.body)).toEqual({ code: code, message: `403 ${makeThrown().clientMessage}` });
    });

    test.each(FORBIDDEN_EXCEPTIONS)("%s is answered to a browser with a 403 page showing its message, and no class name", async (label, makeThrown) =>
    {
        const answer = await answerTo(await wiringThrowing(makeThrown), "GET", "text/html");

        expect(answer.status).toBe(403);
        expect(answer.contentType).toStartWith("text/html");
        expect(answer.body).toContain(makeThrown().clientMessage.replaceAll("'", "&#39;"));
        expect(answer.body).not.toContain(label.split(" ")[0] as string);
    });
});

describe("the Auth module's refusals of what a visitor did — a failed check of one field", () =>
{
    test.each(FAILED_CHECKS)("%s is answered to a script with a 422 naming its field and its one message", async (_label, makeThrown, field) =>
    {
        const answer = await answerTo(await wiringThrowing(makeThrown), "POST", "application/json");
        const message = makeThrown().message;

        expect(answer.status).toBe(422);
        expect(JSON.parse(answer.body)).toEqual({ code: "validation_failed", message: `422 ${message}`, errors: { [field]: [message] } });
    });

    test.each(FAILED_CHECKS)("%s from a browser's form is answered with a 303 back to the form, inside the app", async (_label, makeThrown) =>
    {
        const answer = await answerTo(await wiringThrowing(makeThrown), "POST", "text/html");

        expect(answer.status).toBe(303);
        expect(answer.location).toStartWith(AuthTestWiring.APPLICATION_URL);
        expect(answer.body).toBe("");
    });

    test.each(FAILED_CHECKS)("%s on a GET a browser sent is answered with a 422 page, since a GET is never redirected back to itself", async (_label, makeThrown) =>
    {
        const answer = await answerTo(await wiringThrowing(makeThrown), "GET", "text/html");

        expect(answer.status).toBe(422);
        expect(answer.contentType).toStartWith("text/html");
    });
});

describe("the Auth module's faults in how the app is set up or called — 500", () =>
{
    test.each(SERVER_FAULTS)("%s is answered to a script with a 500 that names no part of the server", async (_label, makeThrown, serverDetail) =>
    {
        const answer = await answerTo(await wiringThrowing(makeThrown), "POST", "application/json");

        expect(answer.status).toBe(500);
        expect(JSON.parse(answer.body)).toEqual({ code: "internal_server_error", message: "500 Internal Server Error" });
        expect(answer.body).not.toContain(serverDetail);
    });

    test.each(SERVER_FAULTS)("%s is answered to a browser with a 500 page that holds neither its message, its code nor its class", async (label, makeThrown, serverDetail) =>
    {
        const answer = await answerTo(await wiringThrowing(makeThrown), "GET", "text/html");
        const thrown = makeThrown();

        expect(answer.status).toBe(500);
        expect(answer.body).not.toContain(serverDetail);
        expect(answer.body).not.toContain(thrown.code);
        expect(answer.body).not.toContain(label);
    });

    test("the server keeps the detail the client is not told: the 500 is logged with the error's own message", async () =>
    {
        const wiring = await AuthTestWiring.create();

        wiring.webRoute("GET", "/refused", () =>
        {
            throw new AuthNotConfiguredError("Auth.findUser()");
        });
        await wiring.client().send("GET", "/refused", { headers: { Accept: "application/json" } });

        const logged = (await errorsCapturedBy(wiring.log)).map((entry) => LogValueNormaliser.toText(entry));

        expect(logged.some((entry) => entry.includes("Auth.findUser() needs the app's users table"))).toBe(true);
    });
});

describe("a user who is not there — 404", () =>
{
    const makeNotFound = (): Error => new UserNotFoundError('select "users"."id" from "users" where "users"."id" = $1');

    test("UserNotFoundError is answered to a script with the 404 an unmatched route gets, naming no statement", async () =>
    {
        const answer = await answerTo(await wiringThrowing(makeNotFound), "POST", "application/json");

        expect(answer.status).toBe(404);
        expect(JSON.parse(answer.body)).toEqual({ code: "not_found", message: "404 Not Found" });
    });

    test("UserNotFoundError is answered to a browser with a 404 page that holds no statement and no table name", async () =>
    {
        const answer = await answerTo(await wiringThrowing(makeNotFound), "GET", "text/html");

        expect(answer.status).toBe(404);
        expect(answer.body).not.toContain("select");
        expect(answer.body).not.toContain("users");
    });
});
