import { describe, expect, test } from "bun:test";

import { CacheControlDirectives } from "#voltis/modules/Http/Headers/CacheControlDirectives";

/**
 * `CacheControlDirectives` reads a `Cache-Control` value back from the
 * text a response carries, whoever wrote it. The shared-cache guard acts
 * on what it reads, so a value outside the header's grammar must read as
 * `unreadable`, never as part of a value: a guard acting on half of one
 * could leave a private response storable.
 */

/** The directives `headerValue` reads as, written back, or `unreadable`. */
function readBack(headerValue: string): string
{
    const parsing = CacheControlDirectives.parse(headerValue);

    return parsing.outcome === "parsed" ? parsing.directives.toHeaderValue() : "unreadable";
}

function directivesOf(headerValue: string): CacheControlDirectives
{
    const parsing = CacheControlDirectives.parse(headerValue);

    if (parsing.outcome !== "parsed")
    {
        throw new Error(`'${headerValue}' was expected to parse.`);
    }

    return parsing.directives;
}

describe("CacheControlDirectives.parse() — values it reads", () =>
{
    test("names are read in lower case, arguments as written", () =>
    {
        expect(readBack("PUBLIC, Max-Age=60, S-MAXAGE=120")).toBe("public, max-age=60, s-maxage=120");
    });

    test("whitespace and tabs around each element are dropped", () =>
    {
        expect(readBack("  public ,\tmax-age=60\t,   no-transform  ")).toBe("public, max-age=60, no-transform");
    });

    test("empty elements carry nothing, and a value of only commas reads as no directives", () =>
    {
        expect(readBack("public, , max-age=60,")).toBe("public, max-age=60");
        expect(readBack(",,, ,")).toBe("");
        expect(readBack("")).toBe("");
    });

    test("a quoted argument may hold commas, spaces, equals signs and escaped quotes", () =>
    {
        expect(readBack('private="set-cookie, x-token", no-cache="a \\"b\\" = c"')).toBe('private="set-cookie, x-token", no-cache="a \\"b\\" = c"');
        expect(directivesOf('private="set-cookie, x-token", max-age=60').has("max-age")).toBe(true);
    });

    test("several header lines joined by commas read as one list", () =>
    {
        expect(readBack("public, max-age=60, private, no-store")).toBe("public, max-age=60, private, no-store");
    });

    test("duplicated directives, and public beside private, are kept as written for the guard to judge", () =>
    {
        const directives = directivesOf("public, public, private");

        expect(directives.toHeaderValue()).toBe("public, public, private");
        expect(directives.has("public")).toBe(true);
        expect(directives.hasUnqualified("private")).toBe(true);
    });

    test("a very long value is read in full", () =>
    {
        const longValue = Array.from({ length: 2_000 }, (_, index) => `x-extension-${index}=${index}`).join(", ");

        expect(readBack(longValue)).toBe(longValue);
    });
});

describe("CacheControlDirectives.parse() — values outside the grammar read as unreadable, never as part of one", () =>
{
    const UNREADABLE: readonly (readonly [string, string])[] = [
        ["an unclosed quote", 'private="set-cookie, public'],
        ["an unclosed quote at the end", 'no-cache="'],
        ["whitespace around the equals sign", "max-age = 60"],
        ["a space inside a name", "max age=60"],
        ["an empty name", "=60"],
        ["an empty argument", "max-age="],
        ["an argument outside the token grammar", "max-age=6 0"],
        ["a quote in the middle of an argument", 'max-age=6"0"'],
        ["a quoted name", '"public"'],
        ["a name outside ASCII", "públic"],
        ["a name holding a slash", "public/private"],
        ["a name holding a semicolon", "public; max-age=60"],
        ["a backslash outside quotes", "max-age=6\\0"],
        ["one bad element among good ones", "public, max-age=60, s maxage=1"],
    ];

    for (const [label, headerValue] of UNREADABLE)
    {
        test(`${label} is unreadable`, () =>
        {
            expect(CacheControlDirectives.parse(headerValue)).toEqual({ outcome: "unreadable" });
        });
    }
});

describe("CacheControlDirectives — reading and rewriting", () =>
{
    test("has() finds a directive with or without an argument, and hasUnqualified() only without", () =>
    {
        const directives = directivesOf('private="set-cookie", max-age=60');

        expect(directives.has("private")).toBe(true);
        expect(directives.hasUnqualified("private")).toBe(false);
        expect(directives.hasUnqualified("max-age")).toBe(false);
        expect(directives.has("public")).toBe(false);
    });

    test("without() and startingWith() hand back new directives and leave the original as it was", () =>
    {
        const original = directivesOf("public, max-age=60");
        const narrowed = original.without((directive) => directive.name === "public").startingWith("private");

        expect(narrowed.toHeaderValue()).toBe("private, max-age=60");
        expect(original.toHeaderValue()).toBe("public, max-age=60");
    });
});
