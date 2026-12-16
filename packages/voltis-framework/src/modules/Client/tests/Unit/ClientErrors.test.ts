import { describe, expect, test } from "bun:test";
import { readdirSync } from "node:fs";

import { ClientError } from "#voltis/modules/Client/Errors/ClientError";
import { EmailUnverifiedException } from "#voltis/modules/Auth/Exceptions/EmailUnverifiedException";
import { CrossOriginRequestError } from "#voltis/modules/Client/Errors/CrossOriginRequestError";
import { CsrfTokenUnavailableError } from "#voltis/modules/Client/Errors/CsrfTokenUnavailableError";
import { EmailUnverifiedError } from "#voltis/modules/Client/Errors/EmailUnverifiedError";
import { RedirectedRequestError } from "#voltis/modules/Client/Errors/RedirectedRequestError";
import { RequestFailedError } from "#voltis/modules/Client/Errors/RequestFailedError";
import { RequestTimedOutError } from "#voltis/modules/Client/Errors/RequestTimedOutError";
import { UnauthenticatedError } from "#voltis/modules/Client/Errors/UnauthenticatedError";
import { ValidationFailedError } from "#voltis/modules/Client/Errors/ValidationFailedError";

/**
 * The errors a page's scripts catch from the client. Each extends
 * `ClientError`, so one `catch` can take them all, carries a code of
 * its own, and keeps its names through a minifier: a page's bundle is
 * minified, so a class's own name is not what tells them apart.
 */

const CAUSE = new Error("the cause");

const CATALOGUE: readonly (readonly [string, ClientError, string])[] = [
    ["CrossOriginRequestError", new CrossOriginRequestError({ cause: CAUSE }), "client-cross-origin-request"],
    ["CsrfTokenUnavailableError", new CsrfTokenUnavailableError("The server answered GET /data/csrf-token with 500 when asked for a CSRF token, so POST / was not sent.", 500, null, { cause: CAUSE }), "client-csrf-token-unavailable"],
    ["EmailUnverifiedError", new EmailUnverifiedError("The server answered GET / with 403: the signed-in user's email address is not verified.", null, { cause: CAUSE }), "client-email-unverified"],
    ["RedirectedRequestError", new RedirectedRequestError("POST", "/action/events", { cause: CAUSE }), "client-request-redirected"],
    ["RequestFailedError", new RequestFailedError("The server answered GET / with 500.", 500, null, { cause: CAUSE }), "client-request-failed"],
    ["RequestTimedOutError", new RequestTimedOutError("POST", "/action/events", 30_000, { cause: CAUSE }), "client-request-timed-out"],
    ["UnauthenticatedError", new UnauthenticatedError("The server answered GET / with 401: nobody is signed in.", null, { cause: CAUSE }), "client-unauthenticated"],
    ["ValidationFailedError", new ValidationFailedError("Invalid.", {}, { cause: CAUSE }), "client-validation-failed"],
];

describe("the client's errors", () =>
{
    test.each(CATALOGUE)("%s extends ClientError and Error, with its code, its names and its cause", (errorName, error, code) =>
    {
        expect(error).toBeInstanceOf(ClientError);
        expect(error).toBeInstanceOf(Error);
        expect(error.code).toBe(code);
        expect(error.name).toBe(errorName);
        expect((error.constructor as unknown as { readonly displayName: string }).displayName).toBe(errorName);
        expect(error.cause).toBe(CAUSE);
    });

    test("every code is the client's own, and no two errors share one", () =>
    {
        const codes = CATALOGUE.map(([, error]) => error.code);

        expect(new Set(codes).size).toBe(codes.length);
        expect(codes.every((code) => code.startsWith("client-"))).toBe(true);
    });

    test("UnauthenticatedError is a RequestFailedError with the 401 and the answer's body, so code that catches a failed request catches a lost sign-in too", () =>
    {
        const error = new UnauthenticatedError("The server answered POST /action/events with 401: nobody is signed in.", { code: "unauthorised" });

        expect(error).toBeInstanceOf(RequestFailedError);
        expect([error.status, error.body]).toEqual([401, { code: "unauthorised" }]);
    });

    test("EmailUnverifiedError is a RequestFailedError with the 403 and the answer's body, and the answer it stands for is the one the server's middleware gives", () =>
    {
        const error = new EmailUnverifiedError("The server answered GET /data/billing with 403.", { code: "email_unverified" });
        const serverRefusal = new EmailUnverifiedException();

        expect(error).toBeInstanceOf(RequestFailedError);
        expect([error.status, error.body]).toEqual([403, { code: "email_unverified" }]);

        // The client cannot import the server's exception, so it holds
        // the status and the code as its own copies. A copy that drifted
        // would leave every such refusal a plain failed request.
        expect<number>(EmailUnverifiedError.STATUS).toBe(serverRefusal.statusCode);
        expect(EmailUnverifiedError.ANSWER_CODE).toBe(serverRefusal.code);
    });

    test("ClientError keeps its own name as its displayName", () =>
    {
        expect(ClientError.displayName).toBe("ClientError");
    });

    test("the catalogue holds every error in Client/Errors/, so a new one cannot be left out", () =>
    {
        const errorFiles = readdirSync(new URL("../../Errors/", import.meta.url).pathname)
            .filter((fileName) => fileName.endsWith(".ts") && fileName !== "ClientError.ts")
            .map((fileName) => fileName.slice(0, -".ts".length))
            .sort();

        expect(CATALOGUE.map(([errorName]) => errorName).sort()).toEqual(errorFiles);
    });
});
