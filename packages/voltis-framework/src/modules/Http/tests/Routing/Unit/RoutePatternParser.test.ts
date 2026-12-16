import { describe, expect, test } from "bun:test";
import { RoutePatternParser } from "#voltis/modules/Http/Routing/Dynamic/RoutePatternParser";
import {
    RoutePatternSegmentKind,
    type RoutePatternSegment,
} from "#voltis/modules/Http/Routing/Dynamic/DynamicRoutePattern";

/**
 * Unit coverage for {@link RoutePatternParser.parse}, the single source of
 * truth that turns a route path string into its ordered segment model.
 *
 * Scope is deliberately narrow: the segment *output* of `parse()` and the
 * structural validations it throws. Inbound matching (DynamicRouteCompiler)
 * and outbound URL materialisation are exercised by their own suites and are
 * not duplicated here.
 *
 * Unicode literals in this file are written with explicit \u escapes so the
 * source stays unambiguous plain text — a precomposed vs decomposed accent or
 * an astral emoji must never depend on how an editor stored raw bytes.
 */

/**
 * Narrows an unknown segment to the PARAM variant so the test can read `name`,
 * `optional`, `constraint`, and `constraintSource` without an unchecked cast.
 * Throwing (rather than asserting) keeps the failure message pointing at the
 * real cause when the kind is wrong.
 */
function expectParamSegment(
    segment: RoutePatternSegment | undefined
): Extract<RoutePatternSegment, { kind: typeof RoutePatternSegmentKind.PARAM }>
{
    if (segment === undefined || segment.kind !== RoutePatternSegmentKind.PARAM)
    {
        throw new Error(`Expected a PARAM segment but received: ${JSON.stringify(segment)}`);
    }

    return segment;
}

function expectStaticSegment(
    segment: RoutePatternSegment | undefined
): Extract<RoutePatternSegment, { kind: typeof RoutePatternSegmentKind.STATIC }>
{
    if (segment === undefined || segment.kind !== RoutePatternSegmentKind.STATIC)
    {
        throw new Error(`Expected a STATIC segment but received: ${JSON.stringify(segment)}`);
    }

    return segment;
}

describe("RoutePatternParser", () => {
    describe("parse — happy paths and segment shapes", () => {
        test("returns an empty segment list for the root path '/'", () => {
            const parser = new RoutePatternParser();

            expect(parser.parse("/")).toEqual([]);
        });

        test("treats an empty input path as the root path and returns no segments", () => {
            // normaliseRoutePath maps "" -> "/", so the parser must agree the
            // empty path carries the same meaning as the root path.
            const parser = new RoutePatternParser();

            expect(parser.parse("")).toEqual([]);
        });

        test("parses a chain of static segments into ordered STATIC literals", () => {
            const parser = new RoutePatternParser();
            const segments = parser.parse("/api/v1/users");

            expect(segments).toEqual([
                { kind: RoutePatternSegmentKind.STATIC, literal: "api" },
                { kind: RoutePatternSegmentKind.STATIC, literal: "v1" },
                { kind: RoutePatternSegmentKind.STATIC, literal: "users" },
            ]);
        });

        test("keeps dots and other URL-legal characters inside a static literal verbatim", () => {
            // A filename-style segment must not be split or stripped — the dot
            // is part of the literal, not a delimiter.
            const parser = new RoutePatternParser();
            const segments = parser.parse("/feed.atom");

            const staticSegment = expectStaticSegment(segments[0]);
            expect(staticSegment.literal).toBe("feed.atom");
            expect(segments).toHaveLength(1);
        });

        test("parses a single ':param' into a required, unconstrained PARAM segment", () => {
            const parser = new RoutePatternParser();
            const segments = parser.parse("/users/:id");

            expect(segments[0]).toEqual({
                kind: RoutePatternSegmentKind.STATIC,
                literal: "users",
            });

            const paramSegment = expectParamSegment(segments[1]);
            expect(paramSegment.name).toBe("id");
            expect(paramSegment.optional).toBe(false);
            expect(paramSegment.constraint).toBeNull();
            expect(paramSegment.constraintSource).toBeNull();
        });

        test("marks a ':param?' segment as optional while leaving its name unconstrained", () => {
            const parser = new RoutePatternParser();
            const segments = parser.parse("/users/:id?");

            const paramSegment = expectParamSegment(segments[1]);
            expect(paramSegment.name).toBe("id");
            expect(paramSegment.optional).toBe(true);
            expect(paramSegment.constraint).toBeNull();
            expect(paramSegment.constraintSource).toBeNull();
        });

        test("captures both the compiled constraint RegExp and its raw source for ':id(\\d+)'", () => {
            const parser = new RoutePatternParser();
            const segments = parser.parse("/users/:id(\\d+)");

            const paramSegment = expectParamSegment(segments[1]);
            expect(paramSegment.name).toBe("id");
            expect(paramSegment.optional).toBe(false);
            expect(paramSegment.constraintSource).toBe("\\d+");
            expect(paramSegment.constraint).toBeInstanceOf(RegExp);

            // The compiled constraint must be fully anchored so a partial match
            // (e.g. "12abc") cannot satisfy it.
            const constraint = paramSegment.constraint;
            if (constraint === null)
            {
                throw new Error("Expected a compiled constraint RegExp for ':id(\\d+)'.");
            }
            expect(constraint.source).toBe("^(?:\\d+)$");
            expect(constraint.test("123")).toBe(true);
            expect(constraint.test("12abc")).toBe(false);
            expect(constraint.test("")).toBe(false);
        });

        test("combines the optional marker and a constraint for ':id(\\d+)?' (optional + constrained)", () => {
            // The boundary case where '?' and '(...)' appear together: the '?'
            // is the optional marker and must be stripped before the constraint
            // is read, so the param is both optional and constrained.
            const parser = new RoutePatternParser();
            const segments = parser.parse("/users/:id(\\d+)?");

            const paramSegment = expectParamSegment(segments[1]);
            expect(paramSegment.name).toBe("id");
            expect(paramSegment.optional).toBe(true);
            expect(paramSegment.constraintSource).toBe("\\d+");
            expect(paramSegment.constraint?.source).toBe("^(?:\\d+)$");
        });

        test("does not treat a '?' inside a constraint as the optional marker for ':id(\\d+?)'", () => {
            // The trailing char is ')', not '?', so the param is required and
            // the lazy quantifier '?' stays part of the constraint source.
            const parser = new RoutePatternParser();
            const segments = parser.parse("/users/:id(\\d+?)");

            const paramSegment = expectParamSegment(segments[1]);
            expect(paramSegment.optional).toBe(false);
            expect(paramSegment.constraintSource).toBe("\\d+?");
            expect(paramSegment.constraint?.source).toBe("^(?:\\d+?)$");
        });

        test("accepts an empty constraint '()' as a valid, vacuously-anchored RegExp", () => {
            // An empty constraint source compiles to ^(?:)$ which matches only
            // the empty string — unusual but well-formed, so it must parse.
            const parser = new RoutePatternParser();
            const segments = parser.parse("/users/:id()");

            const paramSegment = expectParamSegment(segments[1]);
            expect(paramSegment.constraintSource).toBe("");
            expect(paramSegment.constraint?.source).toBe("^(?:)$");
            expect(paramSegment.constraint?.test("")).toBe(true);
            expect(paramSegment.constraint?.test("x")).toBe(false);
        });

        test("accepts underscores and digits after the first letter in a parameter name", () => {
            const parser = new RoutePatternParser();
            const segments = parser.parse("/things/:item_2_id");

            const paramSegment = expectParamSegment(segments[1]);
            expect(paramSegment.name).toBe("item_2_id");
        });

        test("parses a single '*' into a WILDCARD segment named 'wildcard'", () => {
            const parser = new RoutePatternParser();
            const segments = parser.parse("/files/*");

            expect(segments[1]).toEqual({
                kind: RoutePatternSegmentKind.WILDCARD,
                name: "wildcard",
            });
        });

        test("parses a trailing '**' into a GREEDY segment named 'greedyWildcard'", () => {
            const parser = new RoutePatternParser();
            const segments = parser.parse("/files/**");

            expect(segments[1]).toEqual({
                kind: RoutePatternSegmentKind.GREEDY,
                name: "greedyWildcard",
            });
        });

        test("allows a single '*' immediately followed by a trailing '**'", () => {
            // One wildcard and one trailing greedy wildcard is the legal upper
            // bound on wildcard usage; both must coexist in order.
            const parser = new RoutePatternParser();
            const segments = parser.parse("/files/*/**");

            expect(segments.map((segment) => {
                return segment.kind;
            })).toEqual([
                RoutePatternSegmentKind.STATIC,
                RoutePatternSegmentKind.WILDCARD,
                RoutePatternSegmentKind.GREEDY,
            ]);
        });

        test("parses a mixed pattern of static, constrained, optional, wildcard, and greedy segments in order", () => {
            const parser = new RoutePatternParser();
            const segments = parser.parse("/api/users/:id(\\d+)/posts/:slug?/*/**");

            expect(segments.map((segment) => {
                return segment.kind;
            })).toEqual([
                RoutePatternSegmentKind.STATIC,
                RoutePatternSegmentKind.STATIC,
                RoutePatternSegmentKind.PARAM,
                RoutePatternSegmentKind.STATIC,
                RoutePatternSegmentKind.PARAM,
                RoutePatternSegmentKind.WILDCARD,
                RoutePatternSegmentKind.GREEDY,
            ]);

            const constrainedParam = expectParamSegment(segments[2]);
            expect(constrainedParam.name).toBe("id");
            expect(constrainedParam.optional).toBe(false);
            expect(constrainedParam.constraintSource).toBe("\\d+");

            const optionalParam = expectParamSegment(segments[4]);
            expect(optionalParam.name).toBe("slug");
            expect(optionalParam.optional).toBe(true);
            expect(optionalParam.constraint).toBeNull();
        });
    });

    describe("parse — path normalisation", () => {
        test("trims trailing slashes before splitting into segments", () => {
            const parser = new RoutePatternParser();

            expect(parser.parse("/users/profile///")).toEqual([
                { kind: RoutePatternSegmentKind.STATIC, literal: "users" },
                { kind: RoutePatternSegmentKind.STATIC, literal: "profile" },
            ]);
        });

        test("prepends a missing leading slash so a relative-looking path parses identically", () => {
            const parser = new RoutePatternParser();

            expect(parser.parse("users/:id")).toEqual(parser.parse("/users/:id"));
        });

        test("treats a lone trailing slash as the root path", () => {
            // "/" normalises to "/" (the trailing-slash trim never strips the
            // root), so it must yield the empty segment list, not a phantom
            // empty static segment.
            const parser = new RoutePatternParser();

            expect(parser.parse("/")).toEqual([]);
        });
    });

    describe("parse — Unicode and type-domain edge cases in segments", () => {
        test("keeps a non-ASCII static literal byte-for-byte without normalising it", () => {
            // Route pattern literals are matched byte-for-byte, so the parser must
            // preserve a precomposed accented literal untouched — folding Unicode
            // forms would silently merge two distinct routes. The segment
            // "caf\u00e9" uses the single precomposed code point U+00E9 (length 4);
            // written as an escape so the assertion never depends on stored bytes.
            const precomposedSegment = "caf\u00e9";
            const parser = new RoutePatternParser();
            const segments = parser.parse(`/${precomposedSegment}`);

            const staticSegment = expectStaticSegment(segments[0]);
            expect(staticSegment.literal).toBe(precomposedSegment);
            expect(staticSegment.literal.length).toBe(4);
            expect(staticSegment.literal.charCodeAt(3)).toBe(0x00e9);
        });

        test("preserves a combining-mark sequence distinctly from its precomposed form", () => {
            // "e" + U+0301 (combining acute) is NOT collapsed to the precomposed
            // U+00E9; the parser must not apply Unicode normalisation. Both forms
            // are escapes, so the distinction cannot quietly depend on file bytes.
            const decomposedSegment = "cafe\u0301";
            const precomposedSegment = "caf\u00e9";
            const parser = new RoutePatternParser();
            const segments = parser.parse(`/${decomposedSegment}`);

            const staticSegment = expectStaticSegment(segments[0]);
            expect(staticSegment.literal).toBe(decomposedSegment);
            expect(staticSegment.literal).not.toBe(precomposedSegment);
            expect(staticSegment.literal.length).toBe(5);
            expect(staticSegment.literal.charCodeAt(4)).toBe(0x0301);
        });

        test("preserves an astral-plane emoji in a static literal as its two surrogate code units", () => {
            // U+1F642 (slightly-smiling face) has .length === 2 — the parser must
            // not truncate mid-surrogate when slicing or splitting the path.
            const parser = new RoutePatternParser();
            const segments = parser.parse("/reactions/\u{1f642}");

            const staticSegment = expectStaticSegment(segments[1]);
            expect(staticSegment.literal).toBe("\u{1f642}");
            expect(staticSegment.literal.length).toBe(2);
        });

        test("preserves a long static literal without truncation", () => {
            const parser = new RoutePatternParser();
            const longLiteral = "a".repeat(5000);
            const segments = parser.parse(`/${longLiteral}`);

            const staticSegment = expectStaticSegment(segments[0]);
            expect(staticSegment.literal).toBe(longLiteral);
            expect(staticSegment.literal.length).toBe(5000);
        });
    });

    describe("parse — parameter name validation throws", () => {
        test("rejects a parameter name that starts with a digit, naming the offending name", () => {
            // ":1bad" has no constraint parens, so the name regex is the only
            // gate that can reject it — pin that branch via the name in the
            // message rather than just observing a throw.
            const parser = new RoutePatternParser();

            expect(() => {
                return parser.parse("/users/:1bad");
            }).toThrow("Invalid route parameter name '1bad'");
        });

        test("rejects an empty parameter name from a bare ':' segment", () => {
            const parser = new RoutePatternParser();

            expect(() => {
                return parser.parse("/users/:");
            }).toThrow("Invalid route parameter name ''");
        });

        test("rejects an empty parameter name when only the optional marker follows the colon (':?')", () => {
            // The '?' is stripped as the optional marker, leaving an empty name
            // that the name regex must reject — confirms the rejection comes
            // from the name check, not from any wildcard/constraint branch.
            const parser = new RoutePatternParser();

            expect(() => {
                return parser.parse("/users/:?");
            }).toThrow("Invalid route parameter name ''");
        });

        test("rejects a parameter name containing a hyphen, which is outside the legal name alphabet", () => {
            const parser = new RoutePatternParser();

            expect(() => {
                return parser.parse("/users/:user-id");
            }).toThrow("Invalid route parameter name 'user-id'");
        });
    });

    describe("parse — constraint syntax validation throws", () => {
        test("rejects an unterminated constraint (open paren without a closing paren) via the syntax check", () => {
            // ":id(\\d+" opens a constraint but never closes it. This must be
            // caught by the "Invalid route constraint syntax" branch — NOT by
            // the parameter-name regex — so assert that specific message.
            const parser = new RoutePatternParser();

            expect(() => {
                return parser.parse("/users/:id(\\d+");
            }).toThrow("Invalid route constraint syntax");
        });

        test("rejects an unterminated constraint regardless of constraint contents", () => {
            const parser = new RoutePatternParser();

            expect(() => {
                return parser.parse("/users/:id(abc");
            }).toThrow("Invalid route constraint syntax");
        });

        test("rejects a malformed constraint regular expression via the compile-failure branch", () => {
            // "([" closes the paren (so it passes the syntax gate) but compiles
            // to an invalid RegExp — pin the distinct "Invalid route constraint
            // for" message so this case cannot pass by tripping the syntax gate.
            const parser = new RoutePatternParser();

            expect(() => {
                return parser.parse("/files/:id([)");
            }).toThrow("Invalid route constraint for");
        });
    });

    describe("parse — wildcard cardinality and placement validation throws", () => {
        test("rejects more than one single '*' wildcard in a pattern, naming the wildcard limit", () => {
            const parser = new RoutePatternParser();

            expect(() => {
                return parser.parse("/files/*/thumbs/*");
            }).toThrow("Only one '*' wildcard is supported per route pattern");
        });

        test("rejects a greedy '**' that is not the final segment via the trailing-position check", () => {
            const parser = new RoutePatternParser();

            expect(() => {
                return parser.parse("/files/**/thumbs");
            }).toThrow("Greedy wildcard routes must be the final segment");
        });

        test("rejects a greedy '**' followed by a single '*' because '**' is no longer trailing", () => {
            const parser = new RoutePatternParser();

            expect(() => {
                return parser.parse("/files/**/*");
            }).toThrow("Greedy wildcard routes must be the final segment");
        });

        test("rejects two greedy '**' wildcards — the leading one fails the trailing-position check first", () => {
            // Regression guard for double-greedy patterns: a second '**' is only
            // reachable past the first, so the first '**' (now non-trailing)
            // trips the "must be the final segment" branch before the cardinality
            // branch is ever evaluated. The pattern is correctly rejected; this
            // pins WHICH branch does the rejecting.
            const parser = new RoutePatternParser();

            expect(() => {
                return parser.parse("/files/**/**");
            }).toThrow("Greedy wildcard routes must be the final segment");
        });
    });

    describe("parse — output immutability", () => {
        test("returns a frozen segment array for the root path", () => {
            const parser = new RoutePatternParser();

            expect(Object.isFrozen(parser.parse("/"))).toBe(true);
        });

        test("returns a frozen segment array for a populated pattern", () => {
            // The segment model is the shared source of truth for both match
            // compilation and reverse routing; freezing prevents a downstream
            // consumer from mutating another's view of the pattern.
            const parser = new RoutePatternParser();

            expect(Object.isFrozen(parser.parse("/users/:id"))).toBe(true);
        });
    });
});
