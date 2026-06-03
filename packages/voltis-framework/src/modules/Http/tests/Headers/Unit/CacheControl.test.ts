import { describe, expect, test } from "bun:test";
import { CacheControl } from "@voltis/modules/Http/Headers/CacheControl";
import { HttpHeaderError } from "@voltis/modules/Http/Headers/Errors/HttpHeaderError";
import { InvalidCacheDirectiveError } from "@voltis/modules/Http/Headers/Errors/InvalidCacheDirectiveError";

describe("CacheControl", () =>
{
    describe("cacheability factories", () =>
    {
        test("public() emits `public`", () =>
        {
            expect(CacheControl.public().toHeaderValue()).toBe("public");
        });

        test("private() emits `private`", () =>
        {
            expect(CacheControl.private().toHeaderValue()).toBe("private");
        });

        test("noStore() emits `no-store`", () =>
        {
            expect(CacheControl.noStore().toHeaderValue()).toBe("no-store");
        });

        test("noCache() emits `no-cache`", () =>
        {
            expect(CacheControl.noCache().toHeaderValue()).toBe("no-cache");
        });

        test("empty() emits an empty string", () =>
        {
            expect(CacheControl.empty().toHeaderValue()).toBe("");
        });
    });

    describe("directive composition", () =>
    {
        test("public().maxAge(3600) emits `public, max-age=3600`", () =>
        {
            expect(CacheControl.public().maxAge(3600).toHeaderValue()).toBe("public, max-age=3600");
        });

        test("the static-asset idiom public().maxAge(...).immutable() composes", () =>
        {
            expect(CacheControl.public().maxAge(31536000).immutable().toHeaderValue())
                .toBe("public, max-age=31536000, immutable");
        });

        test("private().maxAge(0).mustRevalidate() composes", () =>
        {
            expect(CacheControl.private().maxAge(0).mustRevalidate().toHeaderValue())
                .toBe("private, max-age=0, must-revalidate");
        });

        test("the remaining directives each render their own token", () =>
        {
            expect(CacheControl.empty().sharedMaxAge(120).toHeaderValue()).toBe("s-maxage=120");
            expect(CacheControl.empty().proxyRevalidate().toHeaderValue()).toBe("proxy-revalidate");
            expect(CacheControl.empty().noTransform().toHeaderValue()).toBe("no-transform");
            expect(CacheControl.empty().staleWhileRevalidate(30).toHeaderValue()).toBe("stale-while-revalidate=30");
            expect(CacheControl.empty().staleIfError(60).toHeaderValue()).toBe("stale-if-error=60");
        });
    });

    describe("serialisation ordering", () =>
    {
        test("directives emit in a fixed order regardless of the order they were added", () =>
        {
            // Built back-to-front relative to the emission order; the output must
            // still be max-age, then immutable, then stale-if-error. Deterministic
            // output keeps the header stable and the assertions meaningful.
            const header = CacheControl.empty().staleIfError(5).immutable().maxAge(10).toHeaderValue();

            expect(header).toBe("max-age=10, immutable, stale-if-error=5");
        });
    });

    describe("delta-seconds validation (RFC 9111 §1.2.2)", () =>
    {
        test("accepts zero", () =>
        {
            expect(CacheControl.empty().maxAge(0).toHeaderValue()).toBe("max-age=0");
        });

        test("rejects a negative value", () =>
        {
            expect(() => CacheControl.empty().maxAge(-1)).toThrow(InvalidCacheDirectiveError);
        });

        test("rejects a fractional value rather than silently flooring it", () =>
        {
            // Flooring 1.5 -> 1 would ship a value the caller never wrote. Fail loud.
            expect(() => CacheControl.empty().maxAge(1.5)).toThrow(InvalidCacheDirectiveError);
        });

        test("rejects NaN and Infinity", () =>
        {
            expect(() => CacheControl.empty().maxAge(Number.NaN)).toThrow(InvalidCacheDirectiveError);
            expect(() => CacheControl.empty().maxAge(Number.POSITIVE_INFINITY)).toThrow(InvalidCacheDirectiveError);
        });

        test("the error names the offending directive and value", () =>
        {
            // Pin the message so a regression that drops the diagnostic detail is
            // caught, not merely that *some* error fired.
            expect(() => CacheControl.empty().sharedMaxAge(-5)).toThrow("s-maxage");
            expect(() => CacheControl.empty().sharedMaxAge(-5)).toThrow("-5");
        });

        test("the thrown error belongs to the HttpHeaderError family for catch-all dispatch", () =>
        {
            // Same prototype-chain contract as the entity-tag errors: a catch-all
            // { exceptions: [HttpHeaderError] } handler must match this subclass.
            expect(() => CacheControl.empty().maxAge(-1)).toThrow(HttpHeaderError);
        });
    });

    describe("immutability and conflict handling", () =>
    {
        test("each fluent call returns a new instance, leaving the source unchanged", () =>
        {
            const base = CacheControl.public();

            const extended = base.maxAge(60);

            expect(base.toHeaderValue()).toBe("public");
            expect(extended.toHeaderValue()).toBe("public, max-age=60");
        });

        test("contradictory directives are emitted verbatim — the builder does not police them", () =>
        {
            // no-store + max-age is nonsensical, but Voltis leaves directive
            // semantics to the caches that read them rather than second-guessing
            // a caller's intent.
            expect(CacheControl.noStore().maxAge(60).toHeaderValue()).toBe("no-store, max-age=60");
        });
    });
});
