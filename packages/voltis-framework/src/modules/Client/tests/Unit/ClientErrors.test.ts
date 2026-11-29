import { describe, expect, test } from "bun:test";
import { readdirSync } from "node:fs";

import { ClientError } from "@voltis/modules/Client/Errors/ClientError";
import { CrossOriginRequestError } from "@voltis/modules/Client/Errors/CrossOriginRequestError";
import { RedirectedRequestError } from "@voltis/modules/Client/Errors/RedirectedRequestError";
import { RequestFailedError } from "@voltis/modules/Client/Errors/RequestFailedError";
import { UnauthenticatedError } from "@voltis/modules/Client/Errors/UnauthenticatedError";
import { ValidationFailedError } from "@voltis/modules/Client/Errors/ValidationFailedError";

/**
 * The errors a page's scripts catch from the client. Each extends
 * `ClientError`, so one `catch` can take them all, carries a code of
 * its own, and keeps its names through a minifier: a page's bundle is
 * minified, so a class's own name is not what tells them apart.
 */

const CAUSE = new Error("the cause");

const CATALOGUE: readonly (readonly [string, ClientError, string])[] = [
    ["CrossOriginRequestError", new CrossOriginRequestError({ cause: CAUSE }), "client-cross-origin-request"],
    ["RedirectedRequestError", new RedirectedRequestError("POST", "/action/events", { cause: CAUSE }), "client-request-redirected"],
    ["RequestFailedError", new RequestFailedError("The server answered GET / with 500.", 500, null, { cause: CAUSE }), "client-request-failed"],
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
