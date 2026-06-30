import { testContext } from "@voltis/modules/Testing/Internal/Http/TestRequestFactory";
import { describe, expect, test } from "bun:test";
import { Context } from "@voltis/modules/Http/Context";
import { PayloadTooLargeException } from "@voltis/modules/Http/Exceptions/PayloadTooLargeException";
import { RequestBodyLimitGuard } from "@voltis/modules/Http/RequestBodyLimitGuard";

/**
 * Unit coverage for the kernel's `Content-Length` pre-check — the layer
 * that rejects an HONESTLY-declared oversized body before a single byte
 * is buffered. The guard deliberately trusts only the declared header:
 * absent or non-numeric declarations pass through untouched, because the
 * body-read layer in `HttpRequestBody` (and Bun's transport ceiling)
 * own those cases. That division of labour is what these tests pin.
 */
function contextWithContentLength(declaredContentLength: string | null): Context
{
    const headers: Record<string, string> = {};

    if (declaredContentLength !== null)
    {
        headers["Content-Length"] = declaredContentLength;
    }

    return testContext(new Request("https://voltis.test/items", {
        method: "POST",
        headers: headers,
    }));
}

const guard = new RequestBodyLimitGuard();

describe("RequestBodyLimitGuard", () => {
    describe("declared sizes against the effective limit", () => {
        test("a declared size over the limit throws PayloadTooLargeException — not a generic error", () => {
            const context = contextWithContentLength("600");

            expect(() => guard.enforce(context, 512)).toThrow(PayloadTooLargeException);
        });

        test("the rejection message names both the declared size and the limit, and pins this as the pre-check (declared) path", () => {
            const context = contextWithContentLength("2000");

            expect(() => guard.enforce(context, 1024)).toThrow(
                "The declared request body size of 2000 bytes exceeds the 1024-byte limit for this route."
            );
        });

        test("a declared size exactly at the limit passes — the limit is inclusive (off-by-one boundary guard)", () => {
            const context = contextWithContentLength("512");

            expect(() => guard.enforce(context, 512)).not.toThrow();
        });

        test("a declared size under the limit passes", () => {
            const context = contextWithContentLength("100");

            expect(() => guard.enforce(context, 512)).not.toThrow();
        });

        test("a declared size of zero passes any positive limit", () => {
            const context = contextWithContentLength("0");

            expect(() => guard.enforce(context, 1)).not.toThrow();
        });
    });

    describe("declarations the guard deliberately does not judge", () => {
        test("a missing Content-Length passes — chunked bodies are the body-read layer's job", () => {
            const context = contextWithContentLength(null);

            expect(() => guard.enforce(context, 512)).not.toThrow();
        });

        test("a non-numeric Content-Length passes — Number('abc') is NaN, which is not finite", () => {
            const context = contextWithContentLength("abc");

            expect(() => guard.enforce(context, 512)).not.toThrow();
        });

        test("a partially-numeric Content-Length passes rather than guessing at the prefix", () => {
            // Number("600abc") is NaN — the guard must not extract "600" via
            // a lossy parse (parseInt would), because a permissive read here
            // could disagree with what the server actually buffers.
            const context = contextWithContentLength("600abc");

            expect(() => guard.enforce(context, 512)).not.toThrow();
        });
    });

    describe("a lying declaration is out of scope by design", () => {
        test("a small declared size passes the pre-check even when the actual body is larger — the body-read layer catches the lie", () => {
            // The guard reads ONLY the header; it never touches the body.
            // A request declaring 3 bytes sails through here regardless of
            // what the wire actually carries — `HttpRequestBody`'s
            // assertWithinBodyLimit sees the real byte count later.
            const context = testContext(new Request("https://voltis.test/items", {
                method: "POST",
                headers: { "Content-Length": "3" },
                body: "a".repeat(5000),
            }));

            expect(() => guard.enforce(context, 512)).not.toThrow();
        });
    });
});
