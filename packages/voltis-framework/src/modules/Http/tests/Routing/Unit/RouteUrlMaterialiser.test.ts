import { describe, expect, test } from "bun:test";

import { RouteUrlMaterialiser } from "@voltis/modules/Http/Routing/RouteUrlMaterialiser";
import { RoutePatternParser } from "@voltis/modules/Http/Routing/Dynamic/RoutePatternParser";
import { HttpMethod } from "@voltis/modules/Http/Enums/HttpMethod";
import type { NamedRouteEntry } from "@voltis/modules/Http/Routing/Types/NamedRouteEntry";
import type { RouteParameterMap } from "@voltis/modules/Http/Routing/Types/RouteParameterMap";
import { MissingRouteParameterError } from "@voltis/modules/Http/Routing/Errors/MissingRouteParameterError";
import { InvalidRouteParameterError } from "@voltis/modules/Http/Routing/Errors/InvalidRouteParameterError";

/**
 * Unit tests for {@link RouteUrlMaterialiser.materialise}: the substitution half
 * of reverse routing. It takes a {@link NamedRouteEntry} (whose parsed segments
 * are produced once at compile by {@link RoutePatternParser}) plus a parameter
 * map, and returns a concrete path-and-query string.
 *
 * Inputs are assembled the way the real registry assembles them — parse a path
 * string into segments with the live {@link RoutePatternParser} (not hand-rolled
 * segment literals), then wrap those segments in an entry literal. This keeps the
 * tests pinned to the real segment model rather than a test-only approximation.
 */

const parser = new RoutePatternParser();
const materialiser = new RouteUrlMaterialiser();

/**
 * Builds a {@link NamedRouteEntry} by parsing `path` through the real parser, so
 * the entry's `segments` are exactly what the registry would store at compile.
 */
function namedRouteEntry(
    name: string,
    path: string,
    method: HttpMethod = HttpMethod.GET
): NamedRouteEntry
{
    return {
        name: name,
        path: path,
        method: method,
        segments: parser.parse(path),
    };
}

function materialise(path: string, parameters: RouteParameterMap = {}): string
{
    return materialiser.materialise(namedRouteEntry("test.route", path), parameters);
}

describe("RouteUrlMaterialiser.materialise", () => {

    describe("static-only paths (no parameters to substitute)", () => {
        test("a multi-segment static path is emitted verbatim with a single leading slash", () => {
            expect(materialise("/admin/users/list")).toBe("/admin/users/list");
        });

        test("the root route materialises to '/' even though it has zero segments", () => {
            // RoutePatternParser.parse('/') yields an empty segment list; the
            // materialiser's joinPathSegments must still produce the root slash,
            // never the empty string.
            expect(materialise("/")).toBe("/");
        });

        test("a single static segment materialises to '/segment'", () => {
            expect(materialise("/health")).toBe("/health");
        });

        test("a trailing slash in the route path is normalised away by the parser before materialisation", () => {
            // normaliseRoutePath strips trailing slashes, so '/admin/' parses to
            // a single 'admin' segment and materialises without the trailing slash.
            expect(materialise("/admin/")).toBe("/admin");
        });
    });

    describe("required parameter substitution", () => {
        test("a single required param is looked up, encoded, and spliced into the path", () => {
            expect(materialise("/users/:id", { id: "42" })).toBe("/users/42");
        });

        test("multiple required params are substituted positionally", () => {
            const url = materialise("/users/:userId/posts/:postId", {
                userId: "7",
                postId: "99",
            });

            expect(url).toBe("/users/7/posts/99");
        });

        test("a param sandwiched between static segments keeps the surrounding literals", () => {
            expect(materialise("/v1/users/:id/profile", { id: "3" })).toBe("/v1/users/3/profile");
        });
    });

    describe("non-string parameter value coercion", () => {
        test("a number value is coerced to its decimal string form", () => {
            expect(materialise("/users/:id", { id: 42 })).toBe("/users/42");
        });

        test("the number zero coerces to '0' rather than being treated as absent", () => {
            // Regression: a falsy-but-present numeric value (0) must not be
            // mistaken for a missing parameter — only `undefined` is missing.
            expect(materialise("/items/:count", { count: 0 })).toBe("/items/0");
        });

        test("a boolean true value coerces to the literal string 'true'", () => {
            expect(materialise("/flags/:enabled", { enabled: true })).toBe("/flags/true");
        });

        test("a boolean false value coerces to 'false' and is NOT treated as a missing param", () => {
            // Regression: `false` is falsy but present; only `undefined` triggers
            // the missing-parameter path.
            expect(materialise("/flags/:enabled", { enabled: false })).toBe("/flags/false");
        });

        test("a negative number coerces with its sign preserved", () => {
            expect(materialise("/offset/:n", { n: -5 })).toBe("/offset/-5");
        });
    });

    describe("inline constraint validation", () => {
        test("a value satisfying the route's inline constraint passes through unchanged", () => {
            expect(materialise("/users/:id(\\d+)", { id: "1234" })).toBe("/users/1234");
        });

        test("a coerced numeric value is validated against the constraint as its string form", () => {
            expect(materialise("/users/:id(\\d+)", { id: 1234 })).toBe("/users/1234");
        });

        test("a value violating the constraint throws InvalidRouteParameterError naming the value and constraint", () => {
            // The rejection must come from the constraint check specifically —
            // pin it by class AND by the offending value + constraint source in
            // the message, so a regression that drops constraint enforcement
            // (and silently emits an invalid URL) fails this test.
            let caught: unknown;

            try
            {
                materialise("/users/:id(\\d+)", { id: "abc" });
            }
            catch (error)
            {
                caught = error;
            }

            expect(caught).toBeInstanceOf(InvalidRouteParameterError);
            const invalidError = caught as InvalidRouteParameterError;
            expect(invalidError.parameterName).toBe("id");
            expect(invalidError.value).toBe("abc");
            expect(invalidError.constraintSource).toBe("\\d+");
            expect(invalidError.message).toContain("'abc'");
            expect(invalidError.message).toContain("(\\d+)");
            expect(invalidError.code).toBe("invalid-route-parameter");
        });

        test("a constraint anchored to the full segment rejects a value that only partially matches", () => {
            // The parser wraps the source as `^(?:...)$`, so a value with a
            // trailing non-digit fails even though a prefix matches \\d+. This
            // pins that the materialiser uses the anchored RegExp, not a loose
            // partial match.
            let caught: unknown;

            try
            {
                materialise("/users/:id(\\d+)", { id: "12x" });
            }
            catch (error)
            {
                caught = error;
            }

            expect(caught).toBeInstanceOf(InvalidRouteParameterError);
            expect((caught as InvalidRouteParameterError).value).toBe("12x");
        });

        test("the InvalidRouteParameterError carries the route name for diagnostic context", () => {
            const entry = namedRouteEntry("users.show", "/users/:id(\\d+)");

            let caught: unknown;

            try
            {
                materialiser.materialise(entry, { id: "nope" });
            }
            catch (error)
            {
                caught = error;
            }

            expect(caught).toBeInstanceOf(InvalidRouteParameterError);
            expect((caught as InvalidRouteParameterError).routeName).toBe("users.show");
            expect((caught as InvalidRouteParameterError).message).toContain("users.show");
        });

        describe("constraint is validated against the ENCODED value (round-trip parity with the inbound matcher)", () => {
            // DynamicRouteMatcher tests a route's inline constraint against the
            // RAW, percent-encoded path segment, never the decoded value. The
            // materialiser must validate that same encoded form, so any URL it
            // emits is guaranteed to satisfy its own route's constraint when the
            // matcher re-checks it inbound — never a generated link that 404s
            // against the very route it was built for.

            test("rejects a value whose RAW form satisfies the constraint but whose percent-encoded form does NOT", () => {
                // "a b" satisfies the raw constraint [a-z ]+, but on the wire the
                // segment is "a%20b" — which the matcher tests against the same
                // constraint and rejects. Validating the raw form would emit
                // "/files/a%20b", a URL that 404s against its own route; validating
                // the encoded form (as the matcher does) rejects it up front.
                let caught: unknown;

                try
                {
                    materialise("/files/:name([a-z ]+)", { name: "a b" });
                }
                catch (error)
                {
                    caught = error;
                }

                expect(caught).toBeInstanceOf(InvalidRouteParameterError);
                expect((caught as InvalidRouteParameterError).value).toBe("a b");
                expect((caught as InvalidRouteParameterError).constraintSource).toBe("[a-z ]+");
            });

            test("accepts a value whose percent-encoded form satisfies a constraint written to admit it, emitting the encoded segment", () => {
                // [a-z0-9%]+ admits the percent-encoding, so "a b" → "a%20b"
                // satisfies it and is emitted verbatim. The matcher takes the same
                // view inbound, so this URL matches its route.
                expect(materialise("/files/:name([a-z0-9%]+)", { name: "a b" })).toBe("/files/a%20b");
            });

            test("an ASCII-safe value is unaffected — its encoded and raw forms are identical, so a digit constraint still passes", () => {
                // Pins that the encoded-form check is a no-op for the common case:
                // encodeURIComponent("1234") === "1234", so the \d+ route behaves
                // exactly as before.
                expect(materialise("/users/:id(\\d+)", { id: "1234" })).toBe("/users/1234");
            });
        });
    });

    describe("missing required parameters", () => {
        test("a required param with no supplied value throws MissingRouteParameterError naming the param", () => {
            // Pin the failure path: it must be the missing-required branch, not
            // a constraint failure — assert the specific class and that the
            // message names the absent parameter.
            let caught: unknown;

            try
            {
                materialise("/users/:id", {});
            }
            catch (error)
            {
                caught = error;
            }

            expect(caught).toBeInstanceOf(MissingRouteParameterError);
            const missingError = caught as MissingRouteParameterError;
            expect(missingError.parameterName).toBe("id");
            expect(missingError.message).toContain("'id'");
            expect(missingError.code).toBe("missing-route-parameter");
        });

        test("an explicit undefined value for a required param is treated as missing", () => {
            // Regression: `undefined` (not just an absent key) must trip the
            // missing branch — the materialiser checks `value === undefined`.
            let caught: unknown;

            try
            {
                materialise("/users/:id", { id: undefined as unknown as string });
            }
            catch (error)
            {
                caught = error;
            }

            expect(caught).toBeInstanceOf(MissingRouteParameterError);
            expect((caught as MissingRouteParameterError).parameterName).toBe("id");
        });

        test("the MissingRouteParameterError carries the route name", () => {
            const entry = namedRouteEntry("users.show", "/users/:id");

            let caught: unknown;

            try
            {
                materialiser.materialise(entry, {});
            }
            catch (error)
            {
                caught = error;
            }

            expect(caught).toBeInstanceOf(MissingRouteParameterError);
            expect((caught as MissingRouteParameterError).routeName).toBe("users.show");
        });
    });

    describe("trailing optional parameters", () => {
        test("a trailing optional param that is supplied is substituted normally", () => {
            expect(materialise("/posts/:slug?", { slug: "hello" })).toBe("/posts/hello");
        });

        test("a trailing optional param that is omitted is dropped from the path entirely", () => {
            // The optional segment (and the slash that would precede it) must
            // vanish — not render as a dangling '/' or an empty segment.
            expect(materialise("/posts/:slug?", {})).toBe("/posts");
        });

        test("an optional param after a required one: omitting only the optional keeps the required value", () => {
            expect(materialise("/posts/:id/:slug?", { id: "5" })).toBe("/posts/5");
        });

        test("multiple trailing optionals: omitting all drops every optional segment", () => {
            expect(materialise("/archive/:year?/:month?", {})).toBe("/archive");
        });

        test("multiple trailing optionals: supplying both renders both", () => {
            expect(materialise("/archive/:year?/:month?", { year: "2026", month: "06" }))
                .toBe("/archive/2026/06");
        });

        test("multiple trailing optionals: supplying only the first renders it and drops the rest", () => {
            expect(materialise("/archive/:year?/:month?", { year: "2026" }))
                .toBe("/archive/2026");
        });

        test("multiple trailing optionals: a gap (first omitted, second supplied) drops everything from the gap onward", () => {
            // The materialiser breaks on the first missing optional and stops —
            // so a later supplied optional after an omitted one does NOT render
            // in the path. This pins the documented break-and-stop behaviour
            // (the compiler guarantees optionals trail, so a gap means the caller
            // omitted an earlier one). The 'month' value instead lands in the
            // query string as a leftover, unconsumed parameter.
            expect(materialise("/archive/:year?/:month?", { month: "06" }))
                .toBe("/archive?month=06");
        });

        test("an omitted optional with a leftover non-path param appends only the query, no empty path segment", () => {
            expect(materialise("/posts/:slug?", { page: 2 })).toBe("/posts?page=2");
        });
    });

    describe("trust boundary: optionals being trailing is a compiler guarantee, not re-checked here", () => {
        // The break-on-omitted-optional logic assumes optional params form a
        // trailing suffix. That invariant is enforced upstream by
        // DynamicRoutePatternCompiler at Router.compile() time — a non-trailing
        // optional such as "/a/:opt?/b" is rejected at boot (owned by the
        // DynamicRoutePatternCompiler suite). So a malformed entry can never reach
        // this class in production. These tests deliberately feed it one anyway —
        // the RoutePatternParser does NOT check ordering, so it parses
        // "/a/:opt?/b" without complaint — to document that the materialiser
        // TRUSTS that upstream guarantee and does not re-validate it per call.

        test("a non-trailing optional, when omitted, silently truncates the path instead of erroring — the trusted-upstream contract made visible", () => {
            // Fed "/a/:opt?/b" with `opt` omitted, the break drops `:opt?` AND the
            // required trailing `/b`, yielding "/a" rather than throwing
            // MissingRouteParameterError for `b`. If this assertion ever flips to a
            // throw, the class has started re-checking what the compiler already
            // guarantees — a deliberate behaviour change, not an incidental one.
            const malformedEntry = namedRouteEntry("malformed.route", "/a/:opt?/b");

            expect(materialiser.materialise(malformedEntry, {})).toBe("/a");
        });

        test("the same non-trailing optional, when supplied, renders through so the required tail survives — pinning the truncation to the omitted-optional break, not a parse failure", () => {
            // Supplying `opt` means the break never fires, so the required `/b`
            // still renders. This isolates the truncation above as specifically the
            // break-on-omitted-optional path.
            const malformedEntry = namedRouteEntry("malformed.route", "/a/:opt?/b");

            expect(materialiser.materialise(malformedEntry, { opt: "x" })).toBe("/a/x/b");
        });
    });

    describe("single wildcard captures (the 'wildcard' key)", () => {
        test("a '*' segment is filled from the 'wildcard' key and encoded", () => {
            expect(materialise("/files/*", { wildcard: "report" })).toBe("/files/report");
        });

        test("a missing 'wildcard' value throws MissingRouteParameterError naming 'wildcard'", () => {
            // Pin the required-capture branch: a single '*' is always required,
            // so absence must throw MissingRouteParameterError for the reserved
            // 'wildcard' key — not silently emit an empty segment.
            let caught: unknown;

            try
            {
                materialise("/files/*", {});
            }
            catch (error)
            {
                caught = error;
            }

            expect(caught).toBeInstanceOf(MissingRouteParameterError);
            const missingError = caught as MissingRouteParameterError;
            expect(missingError.parameterName).toBe("wildcard");
            expect(missingError.message).toContain("'wildcard'");
        });

        test("a single wildcard value is fully percent-encoded, including any embedded slash", () => {
            // A single '*' captures exactly one URL segment, so a '/' in its
            // value is content, not a separator — it must be escaped to %2F
            // (unlike the greedy '**' capture, which preserves slashes).
            expect(materialise("/files/*", { wildcard: "a/b" })).toBe("/files/a%2Fb");
        });
    });

    describe("greedy wildcard captures (the 'greedyWildcard' key)", () => {
        test("a '**' segment is filled from the 'greedyWildcard' key", () => {
            expect(materialise("/assets/**", { greedyWildcard: "css/app.css" }))
                .toBe("/assets/css/app.css");
        });

        test("a greedy capture preserves '/' as a path separator but per-segment encodes other reserved chars", () => {
            // 'docs/a b/c' has a space (must become %20) AND slashes (must
            // survive). The materialiser splits on '/' and encodes each part,
            // so slashes pass through while the space is escaped within its part.
            expect(materialise("/assets/**", { greedyWildcard: "docs/a b/c" }))
                .toBe("/assets/docs/a%20b/c");
        });

        test("a greedy capture encodes a reserved char inside a segment without touching the separators", () => {
            // '?' is reserved (would otherwise start a query); inside a greedy
            // segment it must be encoded to %3F, while the surrounding slashes
            // remain real separators.
            expect(materialise("/assets/**", { greedyWildcard: "a/b?c/d" }))
                .toBe("/assets/a/b%3Fc/d");
        });

        test("a missing 'greedyWildcard' value throws MissingRouteParameterError naming 'greedyWildcard'", () => {
            // Pin the greedy required-capture branch specifically.
            let caught: unknown;

            try
            {
                materialise("/assets/**", {});
            }
            catch (error)
            {
                caught = error;
            }

            expect(caught).toBeInstanceOf(MissingRouteParameterError);
            expect((caught as MissingRouteParameterError).parameterName).toBe("greedyWildcard");
        });

        test("a greedy capture with a single segment (no slashes) behaves like a plain encode", () => {
            expect(materialise("/assets/**", { greedyWildcard: "logo.png" }))
                .toBe("/assets/logo.png");
        });

        test("a greedy capture with a leading slash produces an empty leading segment", () => {
            // 'split("/")' on '/x' yields ['', 'x'], so a leading slash in the
            // value materialises as an empty path part. This pins the exact
            // split-and-encode behaviour rather than any leading-slash trimming
            // the materialiser does NOT perform.
            expect(materialise("/assets/**", { greedyWildcard: "/x" }))
                .toBe("/assets//x");
        });
    });

    describe("leftover parameters become a sorted, encoded query suffix", () => {
        test("params not consumed by the path are appended after a '?'", () => {
            expect(materialise("/users/:id", { id: "5", page: 2 }))
                .toBe("/users/5?page=2");
        });

        test("multiple leftover params appear sorted by key for deterministic output", () => {
            // The materialiser delegates to RouteQueryString, which sorts by key;
            // here we assert only that leftovers surface as a sorted query (the
            // serialiser's own minutiae are covered by RouteQueryString's tests).
            expect(materialise("/users/:id", { id: "5", zeta: "1", alpha: "2" }))
                .toBe("/users/5?alpha=2&zeta=1");
        });

        test("a leftover param's key and value are percent-encoded in the query", () => {
            expect(materialise("/search", { "q term": "a b" }))
                .toBe("/search?q%20term=a%20b");
        });

        test("a leftover param whose value is undefined is skipped, not rendered as an empty query", () => {
            // Only present values become query entries; an undefined value is
            // dropped so the URL has no trailing '?' artefact.
            expect(materialise("/users/:id", { id: "5", page: undefined as unknown as string }))
                .toBe("/users/5");
        });

        test("a route with no path params and no leftover params yields no query suffix", () => {
            expect(materialise("/about", {})).toBe("/about");
        });
    });

    describe("parameter value encoding edge cases", () => {
        test("a space in a normal param value is encoded as %20 (not '+')", () => {
            expect(materialise("/q/:term", { term: "hello world" })).toBe("/q/hello%20world");
        });

        test("a '/' inside a normal (non-greedy) param value is encoded as %2F", () => {
            // A single named param is one segment, so a slash in its value is
            // content and must not break out into a new path segment.
            expect(materialise("/files/:name", { name: "a/b/c" })).toBe("/files/a%2Fb%2Fc");
        });

        test("URL-reserved characters in a param value are fully percent-encoded", () => {
            // '?', '#', '&', '=', '+' would all change URL meaning if left raw;
            // each must be escaped so the value round-trips exactly.
            expect(materialise("/q/:term", { term: "a?b#c&d=e+f" }))
                .toBe("/q/a%3Fb%23c%26d%3De%2Bf");
        });

        test("an emoji value (a surrogate pair) is UTF-8 percent-encoded across both code units", () => {
            // "🙂" is U+1F642, a single code point stored as two UTF-16 code
            // units (length === 2). encodeURIComponent emits its 4-byte UTF-8
            // form as four %XX escapes.
            const emoji = "\u{1F642}";
            expect(emoji.length).toBe(2);
            expect(materialise("/react/:emoji", { emoji: emoji }))
                .toBe("/react/%F0%9F%99%82");
        });

        test("a precomposed accented character encodes to its single-code-point UTF-8 bytes", () => {
            // U+00E9 (é, precomposed) is one code point -> two UTF-8 bytes.
            const precomposed = "é";
            expect(precomposed.length).toBe(1);
            expect(materialise("/name/:n", { n: precomposed })).toBe("/name/%C3%A9");
        });

        test("a base letter plus a combining mark encodes both code points distinctly (no silent NFC normalisation)", () => {
            // "e" + U+0301 (combining acute) is two code points that LOOK like
            // "é" but are byte-distinct from the precomposed U+00E9. The
            // materialiser must NOT normalise — it encodes each code point as-is,
            // so the result differs from the precomposed encoding above.
            const decomposed = "é";
            expect(decomposed.length).toBe(2);
            expect(materialise("/name/:n", { n: decomposed })).toBe("/name/e%CC%81");
        });

        test("characters encodeURIComponent leaves unescaped pass through unchanged in a param value", () => {
            // encodeURIComponent does not escape ! ' ( ) * - _ . ~ — the
            // materialiser inherits that, so these survive verbatim in a segment.
            expect(materialise("/raw/:v", { v: "a-b_c.d~e" })).toBe("/raw/a-b_c.d~e");
        });

        test("an empty-string param value renders as an empty path segment", () => {
            // An empty string is present (not undefined), so it is consumed as a
            // path value and yields an empty segment between the slashes — the
            // missing-param branch is NOT taken.
            expect(materialise("/users/:id", { id: "" })).toBe("/users/");
        });

        test("a NUL byte in a param value is encoded as %00 (control char, written as an escape)", () => {
            // U+0000 NUL written as the \\x00 escape keeps this file plain-text;
            // the assertion pins both the encoded output and the underlying byte.
            const valueWithNul = "a\x00b";
            expect(valueWithNul.charCodeAt(1)).toBe(0);
            expect(materialise("/x/:v", { v: valueWithNul })).toBe("/x/a%00b");
        });

        test("a DEL byte in a param value is encoded as %7F (control char, written as an escape)", () => {
            const valueWithDel = "a\x7Fb";
            expect(valueWithDel.charCodeAt(1)).toBe(0x7F);
            expect(materialise("/x/:v", { v: valueWithDel })).toBe("/x/a%7Fb");
        });

        test("a very long param value is encoded in full without truncation", () => {
            const longValue = "x".repeat(5000);
            const url = materialise("/x/:v", { v: longValue });
            expect(url).toBe(`/x/${longValue}`);
            expect(url.length).toBe("/x/".length + 5000);
        });
    });

    describe("combined path-and-query materialisation", () => {
        test("required params, a wildcard, and a leftover query param compose into one URL", () => {
            const url = materialise("/users/:id/files/*", {
                id: "7",
                wildcard: "summary report",
                download: true,
            });

            // id and wildcard are consumed by the path (space in the wildcard
            // value -> %20); 'download' is a leftover -> sorted query suffix.
            expect(url).toBe("/users/7/files/summary%20report?download=true");
        });

        test("a greedy tail plus leftover params keeps slashes in the tail and sorts the query", () => {
            const url = materialise("/docs/**", {
                greedyWildcard: "guide/intro",
                version: "v2",
                lang: "en",
            });

            expect(url).toBe("/docs/guide/intro?lang=en&version=v2");
        });
    });

    describe("HTTP method on the entry does not affect the materialised string", () => {
        test("two entries differing only in method materialise identically (URL is method-agnostic)", () => {
            const getEntry = namedRouteEntry("r.get", "/users/:id", HttpMethod.GET);
            const postEntry = namedRouteEntry("r.post", "/users/:id", HttpMethod.POST);

            expect(materialiser.materialise(getEntry, { id: "9" }))
                .toBe(materialiser.materialise(postEntry, { id: "9" }));
        });
    });
});
