import { describe, expect, test } from "bun:test";
import { HttpException } from "@voltis/modules/Http/Exceptions/HttpException";
import { HttpStatus } from "@voltis/modules/Http/Enums/HttpStatus";
import { MalformedBodyException } from "@voltis/modules/Http/Exceptions/MalformedBodyException";
import { RequestInputSurface } from "@voltis/modules/Http/Enums/RequestInputSurface";
import { UnsafeInputKeyException } from "@voltis/modules/Http/Exceptions/UnsafeInputKeyException";
import { DangerousJsonKeyError } from "@voltis/modules/Utilities/PrototypeSafeJson/Errors/DangerousJsonKeyError";

/**
 * The 400 that refuses request input holding a key able to change an
 * object's prototype. The client must learn which key was refused and
 * whether it was in the body or the query string, while where in the
 * input the key sat stays in the server's own message, since that path
 * is built from the client's keys. This file pins both messages, the
 * status and code, what a handler can read off the exception, and that
 * it is not a `MalformedBodyException`, which `request.tryJson()` would
 * turn into a branch instead of letting it unwind.
 */

function refusalOf(keyName: string, jsonPath: string, surface: RequestInputSurface): UnsafeInputKeyException
{
    return new UnsafeInputKeyException(new DangerousJsonKeyError(keyName, jsonPath), surface);
}

describe("UnsafeInputKeyException", () => {
    describe("status and code", () => {
        test("answers 400 Bad Request: the input is the client's, and parsed cleanly", () => {
            expect(refusalOf("__proto__", "$", RequestInputSurface.Body).statusCode).toBe(HttpStatus.BAD_REQUEST);
        });

        test("carries the code unsafe_input_key, distinct from malformed_body and malformed_input", () => {
            expect(refusalOf("__proto__", "$", RequestInputSurface.Body).code).toBe("unsafe_input_key");
        });
    });

    describe("what the client is told", () => {
        test("a __proto__ key in the body names the key and the body", () => {
            const refusal = refusalOf("__proto__", "$.metadata", RequestInputSurface.Body);

            expect(refusal.clientMessage).toBe('The request body has a "__proto__" key, which is not accepted.');
        });

        test("a __proto__ key in the query string names the query string", () => {
            const refusal = refusalOf("__proto__", "$.filter", RequestInputSurface.Query);

            expect(refusal.clientMessage).toBe('The query string has a "__proto__" key, which is not accepted.');
        });

        test("a constructor key is described with the prototype key it holds, since constructor on its own is accepted", () => {
            const refusal = refusalOf("constructor", "$", RequestInputSurface.Body);

            expect(refusal.clientMessage).toBe('The request body has a "constructor" key holding a "prototype" key, which is not accepted.');
        });

        test("the client message never carries the location, which is built from the client's own keys", () => {
            const refusal = refusalOf("__proto__", "$.<script>alert(1)</script>.deeper", RequestInputSurface.Body);

            expect(refusal.clientMessage).not.toContain("$");
            expect(refusal.clientMessage).not.toContain("<script>");
        });
    });

    describe("what the server keeps", () => {
        test("the message names the key, the surface and the location of the object holding the key", () => {
            const refusal = refusalOf("__proto__", "$.events[0].metadata", RequestInputSurface.Body);

            expect(refusal.message).toBe('The request body has a "__proto__" key in the object at $.events[0].metadata, which is not accepted.');
        });

        test("the DangerousJsonKeyError that found the key is kept as the cause, unchanged", () => {
            const finding = new DangerousJsonKeyError("constructor", "$.settings");
            const refusal = new UnsafeInputKeyException(finding, RequestInputSurface.Query);

            expect(refusal.cause).toBe(finding);
        });

        test("a handler can read the refused key and the surface without parsing the message", () => {
            const refusal = refusalOf("constructor", "$", RequestInputSurface.Query);

            expect(refusal.keyName).toBe("constructor");
            expect(refusal.surface).toBe(RequestInputSurface.Query);
        });
    });

    describe("identity", () => {
        test("sets its name and a minification-safe displayName", () => {
            expect(refusalOf("__proto__", "$", RequestInputSurface.Body).name).toBe("UnsafeInputKeyException");
            expect(UnsafeInputKeyException.displayName).toBe("UnsafeInputKeyException");
        });

        test("is an HttpException, so the default handler answers it, but not a MalformedBodyException, so tryJson() lets it unwind", () => {
            const refusal = refusalOf("__proto__", "$", RequestInputSurface.Body);

            expect(refusal).toBeInstanceOf(HttpException);
            expect(refusal).not.toBeInstanceOf(MalformedBodyException);
        });
    });
});
