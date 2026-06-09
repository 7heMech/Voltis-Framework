import { describe, expect, test } from "bun:test";
import { VaryHeader } from "@voltis/modules/Http/Headers/VaryHeader";

describe("VaryHeader", () =>
{
    describe("parse", () =>
    {
        test("treats a null value as an empty header", () =>
        {
            const header = VaryHeader.parse(null);

            expect(header.toArray()).toEqual([]);
            expect(header.toHeaderValue()).toBeNull();
        });

        test("treats an empty string as an empty header", () =>
        {
            expect(VaryHeader.parse("").toArray()).toEqual([]);
        });

        test("treats a comma/whitespace-only value as an empty header", () =>
        {
            expect(VaryHeader.parse("  ,  , ").toArray()).toEqual([]);
        });

        test("parses a single header name", () =>
        {
            expect(VaryHeader.parse("Accept").toArray()).toEqual(["Accept"]);
        });

        test("parses several comma-separated names, preserving order", () =>
        {
            expect(VaryHeader.parse("Accept, Accept-Encoding").toArray())
                .toEqual(["Accept", "Accept-Encoding"]);
        });

        test("trims surrounding whitespace around each name", () =>
        {
            expect(VaryHeader.parse("  Accept ,  Origin ").toArray())
                .toEqual(["Accept", "Origin"]);
        });

        test("de-duplicates case-insensitively, keeping the first-seen casing", () =>
        {
            // `Vary` field-names are case-insensitive on the wire, so the three
            // spellings are one header; the first casing seen is the one emitted.
            expect(VaryHeader.parse("Origin, origin, ORIGIN").toArray()).toEqual(["Origin"]);
        });

        test("collapses to the wildcard when `*` appears alone", () =>
        {
            expect(VaryHeader.parse("*").toArray()).toEqual(["*"]);
        });

        test("the wildcard overrides named headers when `*` leads", () =>
        {
            // `Vary: *, Accept` is nonsensical — `*` already means "every header",
            // so a wildcard anywhere collapses the whole set to a bare `*`.
            expect(VaryHeader.parse("*, Accept").toArray()).toEqual(["*"]);
        });

        test("the wildcard overrides named headers when `*` trails", () =>
        {
            expect(VaryHeader.parse("Accept, *").toArray()).toEqual(["*"]);
        });
    });

    describe("add", () =>
    {
        test("adds a name to an empty header", () =>
        {
            expect(VaryHeader.parse(null).add("Accept").toArray()).toEqual(["Accept"]);
        });

        test("accumulates names across successive calls", () =>
        {
            expect(VaryHeader.parse(null).add("Origin").add("Accept").toArray())
                .toEqual(["Origin", "Accept"]);
        });

        test("merges several names given in one call", () =>
        {
            expect(VaryHeader.parse(null).add("Origin", "Accept").toArray())
                .toEqual(["Origin", "Accept"]);
        });

        test("ignores empty and whitespace-only names", () =>
        {
            expect(VaryHeader.parse(null).add("Accept", "", "   ").toArray()).toEqual(["Accept"]);
        });

        test("trims names before storing them", () =>
        {
            expect(VaryHeader.parse(null).add("  Accept  ").toArray()).toEqual(["Accept"]);
        });

        test("de-duplicates case-insensitively across calls, keeping the first casing", () =>
        {
            expect(VaryHeader.parse(null).add("Accept").add("accept").toArray()).toEqual(["Accept"]);
        });

        test("a `*` overrides previously accumulated names", () =>
        {
            expect(VaryHeader.parse(null).add("Accept").add("*").toArray()).toEqual(["*"]);
        });

        test("the wildcard is sticky — later names cannot clear it", () =>
        {
            expect(VaryHeader.parse(null).add("*").add("Accept", "Origin").toArray()).toEqual(["*"]);
        });

        test("a `*` mixed with names in a single call collapses to the wildcard", () =>
        {
            expect(VaryHeader.parse(null).add("Accept", "*").toArray()).toEqual(["*"]);
        });
    });

    describe("toHeaderValue", () =>
    {
        test("returns null for an empty header so the caller omits it", () =>
        {
            expect(VaryHeader.parse(null).toHeaderValue()).toBeNull();
        });

        test("joins names with a comma and space", () =>
        {
            expect(VaryHeader.parse("Accept, Origin").toHeaderValue()).toBe("Accept, Origin");
        });

        test("returns a bare `*` for the wildcard", () =>
        {
            expect(VaryHeader.parse("*").toHeaderValue()).toBe("*");
        });
    });

    describe("toArray", () =>
    {
        test("returns a fresh array on every call — the internal state is never leaked", () =>
        {
            const header = VaryHeader.parse("Accept, Origin");

            expect(header.toArray()).not.toBe(header.toArray());
            expect(header.toArray()).toEqual(["Accept", "Origin"]);
        });
    });

    describe("immutability", () =>
    {
        test("add() returns a new instance, leaving the original unchanged", () =>
        {
            const base = VaryHeader.parse("Accept");
            const extended = base.add("Origin");

            expect(base).not.toBe(extended);
            expect(base.toArray()).toEqual(["Accept"]);
            expect(extended.toArray()).toEqual(["Accept", "Origin"]);
        });
    });
});
