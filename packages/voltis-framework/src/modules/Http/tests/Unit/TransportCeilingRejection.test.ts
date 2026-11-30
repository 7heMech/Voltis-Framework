import { describe, expect, test } from "bun:test";
import { HttpStatus } from "@voltis/modules/Http/Enums/HttpStatus";
import { PayloadTooLargeException } from "@voltis/modules/Http/Exceptions/PayloadTooLargeException";
import { TransportCeilingRejection } from "@voltis/modules/Http/TransportCeilingRejection";

/**
 * The one recogniser both body-read modes use for Bun's transport-ceiling
 * rejection. It must claim Bun's own error and nothing else: a false match
 * would turn a client disconnect (the kernel's quiet path) or a genuine
 * failure (the 500 path) into a 413.
 */

// Bun 1.4.2's exact error for a read cut off at `maxRequestBodySize`.
const BUN_CEILING_MESSAGE = "Request body exceeded maxRequestBodySize";

describe("TransportCeilingRejection", () =>
{
    describe("matches()", () =>
    {
        test("claims Bun's own transport-ceiling rejection", () =>
        {
            expect(TransportCeilingRejection.matches(new Error(BUN_CEILING_MESSAGE))).toBe(true);
        });

        test("leaves a client disconnect's AbortError to the kernel's quiet-abort path", () =>
        {
            const disconnect = new DOMException("The connection was closed.", "AbortError");

            expect(TransportCeilingRejection.matches(disconnect)).toBe(false);
        });

        test("leaves unrelated read failures to their own classification", () =>
        {
            expect(TransportCeilingRejection.matches(new TypeError("Body already used"))).toBe(false);
            expect(TransportCeilingRejection.matches(new Error("socket hang up"))).toBe(false);
        });

        test("ignores a non-Error that merely carries the same text — only a thrown runtime error qualifies", () =>
        {
            expect(TransportCeilingRejection.matches(BUN_CEILING_MESSAGE)).toBe(false);
            expect(TransportCeilingRejection.matches({ message: BUN_CEILING_MESSAGE })).toBe(false);
            expect(TransportCeilingRejection.matches(null)).toBe(false);
            expect(TransportCeilingRejection.matches(undefined)).toBe(false);
        });
    });

    describe("toPayloadTooLarge()", () =>
    {
        test("builds the framework's 413 naming the transport ceiling for the server, telling the client nothing of it, and keeping Bun's error as cause", () =>
        {
            const bunRejection = new Error(BUN_CEILING_MESSAGE);

            const payloadTooLarge = TransportCeilingRejection.toPayloadTooLarge(bunRejection);

            expect(payloadTooLarge).toBeInstanceOf(PayloadTooLargeException);
            expect(payloadTooLarge.statusCode).toBe(HttpStatus.PAYLOAD_TOO_LARGE);
            expect(payloadTooLarge.code).toBe("payload_too_large");
            // The path-unique wording: no per-route layer mentions the
            // transport ceiling, so a 413 in a log or test says which fired.
            expect(payloadTooLarge.message).toContain("server-wide transport ceiling");
            // The client is told only that the body is too large: neither
            // the runtime nor its setting.
            expect(payloadTooLarge.clientMessage).toBe("The request body is larger than this server accepts.");
            expect(payloadTooLarge.clientMessage).not.toContain("Bun");
            expect(payloadTooLarge.cause).toBe(bunRejection);
        });
    });
});
