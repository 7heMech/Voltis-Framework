import { describe, expect, test } from "bun:test";
import { EntityTag } from "#voltis/modules/Http/Headers/EntityTag";
import { HttpHeaderError } from "#voltis/modules/Http/Headers/Errors/HttpHeaderError";
import { InvalidEntityTagError } from "#voltis/modules/Http/Headers/Errors/InvalidEntityTagError";

describe("EntityTag", () =>
{
    describe("create", () =>
    {
        test("wraps a bare opaque value in quotes as a strong tag", () =>
        {
            const tag = EntityTag.create("xyzzy");

            expect(tag.value).toBe("xyzzy");
            expect(tag.isWeak).toBe(false);
            expect(tag.toHeaderValue()).toBe("\"xyzzy\"");
        });

        test("emits a weak tag with the W/ prefix when { weak: true }", () =>
        {
            const tag = EntityTag.create("xyzzy", { weak: true });

            expect(tag.isWeak).toBe(true);
            expect(tag.toHeaderValue()).toBe("W/\"xyzzy\"");
        });

        test("tolerates and strips a single surrounding quote pair", () =>
        {
            // A caller who passes an already-quoted value should still get the
            // expected opaque value, not a double-quoted one.
            const tag = EntityTag.create("\"xyzzy\"");

            expect(tag.value).toBe("xyzzy");
            expect(tag.toHeaderValue()).toBe("\"xyzzy\"");
        });

        test("accepts an empty opaque value (the legal empty entity-tag)", () =>
        {
            const tag = EntityTag.create("");

            expect(tag.value).toBe("");
            expect(tag.toHeaderValue()).toBe("\"\"");
        });

        test("throws InvalidEntityTagError when the value contains a double quote", () =>
        {
            // An embedded DQUOTE would close the opaque-tag early and break the
            // wire syntax (RFC 9110 §8.8.3 etagc excludes 0x22).
            expect(() => EntityTag.create("a\"b")).toThrow(InvalidEntityTagError);
        });

        test("throws InvalidEntityTagError when the value contains a control character", () =>
        {
            expect(() => EntityTag.create("a\nb")).toThrow(InvalidEntityTagError);
        });

        test("throws InvalidEntityTagError when the value contains DEL (0x7F)", () =>
        {
            expect(() => EntityTag.create("a\x7Fb")).toThrow(InvalidEntityTagError);
        });

        test("the thrown error belongs to the HttpHeaderError family for catch-all dispatch", () =>
        {
            // Documented contract: { exceptions: [HttpHeaderError], handler }
            // matches every subclass via prototype-chain dispatch. Pin the chain
            // so refactoring the base cannot silently break that family handler.
            expect(() => EntityTag.create("bad\"value")).toThrow(HttpHeaderError);
        });
    });

    describe("parse", () =>
    {
        test("parses a strong quoted tag", () =>
        {
            const tag = EntityTag.parse("\"xyzzy\"");

            expect(tag).not.toBeNull();
            expect(tag?.value).toBe("xyzzy");
            expect(tag?.isWeak).toBe(false);
        });

        test("parses a weak tag with the W/ prefix", () =>
        {
            const tag = EntityTag.parse("W/\"xyzzy\"");

            expect(tag).not.toBeNull();
            expect(tag?.value).toBe("xyzzy");
            expect(tag?.isWeak).toBe(true);
        });

        test("trims surrounding whitespace before parsing", () =>
        {
            const tag = EntityTag.parse("  \"xyzzy\"  ");

            expect(tag?.value).toBe("xyzzy");
        });

        test("returns null for an unquoted token", () =>
        {
            // Without the surrounding quotes it is not a well-formed entity-tag.
            expect(EntityTag.parse("xyzzy")).toBeNull();
        });

        test("returns null for an empty string", () =>
        {
            expect(EntityTag.parse("")).toBeNull();
        });

        test("returns null for a W/ prefix without a quoted body", () =>
        {
            expect(EntityTag.parse("W/xyzzy")).toBeNull();
        });

        test("returns null for a quoted token whose opaque value contains an illegal character", () =>
        {
            // Distinct from the unquoted-token case: here the framing is correct
            // but a DEL (0x7F) inside the quotes is not valid etagc, so parse
            // rejects a token that could never have been legitimately emitted.
            expect(EntityTag.parse("\"a\x7Fb\"")).toBeNull();
        });
    });

    describe("parseList", () =>
    {
        test("parses a single tag", () =>
        {
            const tags = EntityTag.parseList("\"a\"");

            expect(tags.map((tag) => tag.value)).toEqual(["a"]);
        });

        test("parses a comma-separated list of mixed strong and weak tags", () =>
        {
            const tags = EntityTag.parseList("\"a\", \"b\", W/\"c\"");

            expect(tags.map((tag) => tag.value)).toEqual(["a", "b", "c"]);
            expect(tags.map((tag) => tag.isWeak)).toEqual([false, false, true]);
        });

        test("does NOT split on a comma inside a quoted opaque value", () =>
        {
            // A comma (0x2C) is a legal etagc character, so it can appear inside
            // the opaque value. A naive split(",") would corrupt the first tag
            // into "a and b" — the quote-aware scanner must keep "a,b" whole.
            const tags = EntityTag.parseList("\"a,b\", \"c\"");

            expect(tags.map((tag) => tag.value)).toEqual(["a,b", "c"]);
        });

        test("skips malformed tokens rather than discarding the whole list", () =>
        {
            const tags = EntityTag.parseList("\"a\", garbage, \"b\"");

            expect(tags.map((tag) => tag.value)).toEqual(["a", "b"]);
        });

        test("returns an empty array for an empty header value", () =>
        {
            expect(EntityTag.parseList("")).toEqual([]);
        });
    });

    describe("comparison (RFC 9110 §8.8.3.2)", () =>
    {
        test("weakMatches is true for identical opaque values regardless of the weak flag", () =>
        {
            // Weak comparison ignores the W/ flag — this is the comparison
            // If-None-Match uses (§13.1.2).
            const strong = EntityTag.create("v1");
            const weak = EntityTag.create("v1", { weak: true });

            expect(strong.weakMatches(weak)).toBe(true);
            expect(weak.weakMatches(strong)).toBe(true);
        });

        test("weakMatches is false for different opaque values", () =>
        {
            expect(EntityTag.create("v1").weakMatches(EntityTag.create("v2"))).toBe(false);
        });

        test("strongMatches requires BOTH tags strong and the opaque values identical", () =>
        {
            const strongA = EntityTag.create("v1");
            const strongB = EntityTag.create("v1");
            const weak = EntityTag.create("v1", { weak: true });

            expect(strongA.strongMatches(strongB)).toBe(true);
            expect(strongA.strongMatches(weak)).toBe(false);
            expect(weak.strongMatches(weak)).toBe(false);
        });
    });

    describe("toHeaderValue round-trip", () =>
    {
        test("a created tag re-parses to an equal tag", () =>
        {
            const original = EntityTag.create("xyzzy", { weak: true });

            const reparsed = EntityTag.parse(original.toHeaderValue());

            expect(reparsed?.value).toBe(original.value);
            expect(reparsed?.isWeak).toBe(original.isWeak);
        });
    });
});
