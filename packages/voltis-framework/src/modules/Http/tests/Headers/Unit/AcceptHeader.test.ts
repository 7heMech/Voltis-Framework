import { describe, expect, test } from "bun:test";
import { AcceptHeader } from "#voltis/modules/Http/Headers/AcceptHeader";
import { MediaType } from "#voltis/modules/Http/Enums/MediaType";

describe("AcceptHeader", () =>
{
    describe("parse() and isIndifferent", () =>
    {
        test("treats a null header as indifferent and accepting everything at quality 1", () =>
        {
            // RFC 9110 §12.5.1: an absent Accept means "accept anything". The
            // client expressed no preference, so isIndifferent must be true so
            // wantsJson can fall back to the XHR signal.
            const header = AcceptHeader.parse(null);

            expect(header.isIndifferent).toBe(true);
            expect(header.quality("application/json")).toBe(1);
            expect(header.quality("text/html")).toBe(1);
            expect(header.quality("application/octet-stream")).toBe(1);
            expect(header.accepts("anything/at-all")).toBe(true);
        });

        test("treats an empty-string header as indifferent and accepting everything at quality 1", () =>
        {
            const header = AcceptHeader.parse("");

            expect(header.isIndifferent).toBe(true);
            expect(header.quality("application/json")).toBe(1);
            expect(header.accepts("text/html")).toBe(true);
        });

        test("treats a whitespace-only header as indifferent and accepting everything at quality 1", () =>
        {
            // Whitespace-only trims to empty, so it is the same case as an
            // absent header: indifferent, accept-anything.
            const header = AcceptHeader.parse("   \t  ");

            expect(header.isIndifferent).toBe(true);
            expect(header.quality("application/json")).toBe(1);
            expect(header.accepts("text/html")).toBe(true);
        });

        test("treats a single bare wildcard */* as indifferent", () =>
        {
            const header = AcceptHeader.parse("*/*");

            expect(header.isIndifferent).toBe(true);
            expect(header.quality("application/json")).toBe(1);
            expect(header.accepts("text/html")).toBe(true);
        });

        test("a header that parses to ZERO usable ranges accepts everything but is NOT indifferent", () =>
        {
            // Distinction that drives wantsJson: the client DID send a header
            // (so it is not indifferent and must not get XHR-style defaulting),
            // but every range was unusable, so for matching purposes it accepts
            // anything. isIndifferent === false is the load-bearing assertion.
            const header = AcceptHeader.parse("garbage-with-no-slash, another-bad-token");

            expect(header.isIndifferent).toBe(false);
            expect(header.quality("application/json")).toBe(1);
            expect(header.accepts("text/html")).toBe(true);
        });

        test("a single all-malformed token (no slash) accepts everything but is NOT indifferent", () =>
        {
            const header = AcceptHeader.parse("just-a-token");

            expect(header.isIndifferent).toBe(false);
            expect(header.accepts("application/json")).toBe(true);
        });

        test("a concrete header is not indifferent", () =>
        {
            const header = AcceptHeader.parse("application/json");

            expect(header.isIndifferent).toBe(false);
            expect(header.accepts("application/json")).toBe(true);
        });

        test("a lone wildcard stays indifferent even with a positive quality factor; a wildcard alongside a concrete range is not indifferent", () =>
        {
            // A q-factor above 0 does not change "no preference" — the client
            // still accepts anything. (A q=0 wildcard is the exception, pinned
            // by the regression test below.) A second range fails the
            // single-range condition isIndifferent depends on, so the header is
            // no longer flagged indifferent.
            const justWildcardWithQuality = AcceptHeader.parse("*/*;q=0.5");
            expect(justWildcardWithQuality.isIndifferent).toBe(true);

            const wildcardPlusConcrete = AcceptHeader.parse("*/*, application/json");
            expect(wildcardPlusConcrete.isIndifferent).toBe(false);
        });

        test("Regression: a lone full wildcard with q=0 (\"accept nothing\") is NOT indifferent, so prefers() returns null instead of offered[0]", () =>
        {
            // RFC 9110 §12.5.1: a full wildcard with q=0 means the client
            // accepts nothing. isIndifferent is computed structurally (a single
            // full wildcard), so without the quality guard this header would be
            // flagged indifferent and prefers() would short-circuit to
            // offered[0] — serving a representation the client explicitly
            // refused, and letting a veto-all client through the produces 406
            // gate. The quality guard pins q=0 as not-indifferent.
            const acceptNothing = AcceptHeader.parse("*/*;q=0");

            expect(acceptNothing.isIndifferent).toBe(false);
            expect(acceptNothing.prefers(["application/json"])).toBeNull();
            expect(acceptNothing.prefers(["application/json", "text/html"])).toBeNull();
            expect(acceptNothing.accepts("application/json")).toBe(false);
            expect(acceptNothing.quality("application/json")).toBe(0);
        });
    });

    describe("quality()", () =>
    {
        test("returns the quality of an exact type/subtype match", () =>
        {
            const header = AcceptHeader.parse("application/json;q=0.8");

            expect(header.quality("application/json")).toBe(0.8);
        });

        test("returns the quality of a subtype-wildcard match (type/*)", () =>
        {
            const header = AcceptHeader.parse("application/*;q=0.6");

            expect(header.quality("application/json")).toBe(0.6);
            expect(header.quality("application/xml")).toBe(0.6);
        });

        test("a subtype-wildcard (type/*) does NOT match an offered type with a different top-level type", () =>
        {
            // The subtype-wildcard branch guards on the top-level type, so
            // application/* must cover application/anything yet reject every
            // text/* offer. Pins the type guard: without it, type/* would
            // collapse into a full wildcard and accept everything.
            const header = AcceptHeader.parse("application/*");

            expect(header.accepts("application/json")).toBe(true);
            expect(header.quality("text/html")).toBe(0);
            expect(header.accepts("text/plain")).toBe(false);
        });

        test("returns 0 for a type that no range covers", () =>
        {
            const header = AcceptHeader.parse("application/json");

            expect(header.quality("text/html")).toBe(0);
        });

        test("returns the quality of the full wildcard when only */* is present", () =>
        {
            const header = AcceptHeader.parse("*/*;q=0.3");

            expect(header.quality("image/png")).toBe(0.3);
        });

        test("the MOST-SPECIFIC matching range wins over a broader one regardless of quality ordering", () =>
        {
            // text/html;q=0.9 is more specific than */*;q=1. The most-specific
            // rule must select 0.9 for text/html even though the wildcard has a
            // higher quality. text/plain is covered only by the wildcard, so 1.
            const header = AcceptHeader.parse("text/html;q=0.9, */*;q=1");

            expect(header.quality("text/html")).toBe(0.9);
            expect(header.quality("text/plain")).toBe(1);
        });

        test("a subtype-wildcard beats a full wildcard for the same offered type", () =>
        {
            // application/* (specificity 1) is more specific than */* (0), so
            // application/json takes 0.5, while text/plain (only the full
            // wildcard matches) takes 0.2.
            const header = AcceptHeader.parse("application/*;q=0.5, */*;q=0.2");

            expect(header.quality("application/json")).toBe(0.5);
            expect(header.quality("text/plain")).toBe(0.2);
        });

        test("Regression: a specific q=0 vetoes a positive full wildcard by specificity", () =>
        {
            // q=0-veto-by-specificity: a more specific range must override a
            // broader one even when the broader one has higher quality. */*;q=1
            // would accept application/json, but application/json;q=0 is more
            // specific (2 > 0) and pins quality 0 — so JSON is unacceptable
            // while text/html still rides the wildcard at quality 1.
            const header = AcceptHeader.parse("*/*, application/json;q=0");

            expect(header.quality("application/json")).toBe(0);
            expect(header.quality("text/html")).toBe(1);
            expect(header.accepts("application/json")).toBe(false);
            expect(header.accepts("text/html")).toBe(true);
        });

        test("Regression: a subtype q=0 vetoes the exact type even when a positive type-wildcard is present", () =>
        {
            // application/json;q=0 (specificity 2) beats application/*;q=0.9
            // (specificity 1), so JSON is vetoed to 0, but application/xml is
            // still accepted via the type-wildcard at 0.9.
            const header = AcceptHeader.parse("application/*;q=0.9, application/json;q=0");

            expect(header.quality("application/json")).toBe(0);
            expect(header.quality("application/xml")).toBe(0.9);
        });
    });

    describe("accepts()", () =>
    {
        test("is true when quality is greater than 0", () =>
        {
            const header = AcceptHeader.parse("application/json;q=0.01");

            expect(header.accepts("application/json")).toBe(true);
        });

        test("is false when quality is exactly 0", () =>
        {
            const header = AcceptHeader.parse("application/json;q=0");

            expect(header.accepts("application/json")).toBe(false);
        });

        test("is false when no range matches the offered type", () =>
        {
            const header = AcceptHeader.parse("text/html");

            expect(header.accepts("application/json")).toBe(false);
        });
    });

    describe("prefers()", () =>
    {
        test("returns null when nothing is offered", () =>
        {
            const header = AcceptHeader.parse("application/json");

            expect(header.prefers([])).toBeNull();
        });

        test("returns the FIRST offered type when the client is indifferent", () =>
        {
            // Indifferent clients defer to the server's own ordering, which is
            // the order it lists what it can produce.
            const header = AcceptHeader.parse(null);

            expect(header.prefers(["text/html", "application/json"])).toBe("text/html");
            expect(header.prefers(["application/json", "text/html"])).toBe("application/json");
        });

        test("returns the highest-quality offered type", () =>
        {
            const header = AcceptHeader.parse("text/html;q=0.4, application/json;q=0.9");

            expect(header.prefers(["text/html", "application/json"])).toBe("application/json");
        });

        test("resolves ties to the earlier-offered type", () =>
        {
            // Both offered types negotiate to quality 1; prefers must keep the
            // earlier of the two because the loop only replaces on strictly
            // greater quality.
            const header = AcceptHeader.parse("application/json, text/html");

            expect(header.prefers(["text/html", "application/json"])).toBe("text/html");
            expect(header.prefers(["application/json", "text/html"])).toBe("application/json");
        });

        test("returns null when the client accepts none of the offered types", () =>
        {
            const header = AcceptHeader.parse("text/html");

            expect(header.prefers(["application/json", "application/xml"])).toBeNull();
        });

        test("treats a q=0 offered type as unacceptable and falls through to a positive alternative", () =>
        {
            // application/json is vetoed to 0 by the explicit q=0; text/html
            // rides the wildcard at quality 1, so it must be preferred.
            const header = AcceptHeader.parse("*/*, application/json;q=0");

            expect(header.prefers(["application/json", "text/html"])).toBe("text/html");
        });

        test("returns null when every offered type is vetoed to q=0", () =>
        {
            const header = AcceptHeader.parse("application/json;q=0, text/html;q=0");

            expect(header.prefers(["application/json", "text/html"])).toBeNull();
        });

        test("preserves the caller's exact spelling rather than the header's normalised form", () =>
        {
            // The header is lowercased internally, but prefers must echo back
            // the string the caller passed — mixed case included — so the
            // caller can use it directly as a Content-Type.
            const header = AcceptHeader.parse("application/json");

            expect(header.prefers(["Application/JSON"])).toBe("Application/JSON");
        });

        test("echoes the winning candidate's spelling when a later mixed-case offer wins on quality, not the first offered type", () =>
        {
            // Distinguishes the quality-comparison path from the indifferent
            // first-offered path: the header is concrete (not indifferent), the
            // first offered type is unacceptable, and the winning offer is a
            // later, differently-cased string. The returned value must be that
            // later candidate's exact spelling — proving prefers echoes the
            // winner reached through the quality loop, never offered[0].
            const header = AcceptHeader.parse("application/json;q=0.9, text/html;q=0");

            expect(header.prefers(["text/html", "Application/JSON"])).toBe("Application/JSON");
        });

        test("an indifferent client returns the first offered type in the caller's spelling", () =>
        {
            const header = AcceptHeader.parse(null);

            expect(header.prefers(["APPLICATION/JSON", "text/html"])).toBe("APPLICATION/JSON");
        });
    });

    describe("rankOf()", () =>
    {
        test("returns the index of the matching range in the sorted list", () =>
        {
            // Sorted by quality desc: application/json (0.9) at index 0,
            // text/html (0.5) at index 1.
            const header = AcceptHeader.parse("text/html;q=0.5, application/json;q=0.9");

            expect(header.rankOf("application/json")).toBe(0);
            expect(header.rankOf("text/html")).toBe(1);
        });

        test("returns +Infinity when no range matches the offered type", () =>
        {
            const header = AcceptHeader.parse("application/json");

            expect(header.rankOf("image/png")).toBe(Number.POSITIVE_INFINITY);
        });

        test("Regression: rankOf matches STRUCTURALLY and does NOT apply the q=0 veto", () =>
        {
            // This is why wantsJson pairs rankOf with acceptsJson: a q=0 range
            // still structurally matches and returns its index. The fixture is
            // crafted so application/json;q=0 is the ONLY range that can match
            // application/json (text/html is a different family), so if rankOf
            // silently treated q=0 as "no match" it would return Infinity. It
            // must return the index instead. Sorted by quality desc, text/html
            // (q=1) is index 0 and application/json (q=0) is index 1, so the
            // expected structural rank is 1 — Infinity here would be a
            // regression that the wantsJson pairing was built to survive.
            const header = AcceptHeader.parse("text/html, application/json;q=0");

            expect(header.rankOf("application/json")).toBe(1);
            expect(header.rankOf("application/json")).not.toBe(Number.POSITIVE_INFINITY);
            // Proof the veto is real elsewhere: accepts still reports false.
            expect(header.accepts("application/json")).toBe(false);
        });

        test("returns the index of the broadest matching range when only a wildcard is present", () =>
        {
            const header = AcceptHeader.parse("*/*");

            expect(header.rankOf("application/json")).toBe(0);
        });
    });

    describe("acceptsJson / acceptsHtml / acceptsXml", () =>
    {
        test("acceptsJson is true for an explicit application/json", () =>
        {
            const header = AcceptHeader.parse(MediaType.Json);

            expect(header.acceptsJson()).toBe(true);
            expect(header.acceptsHtml()).toBe(false);
        });

        test("acceptsHtml is true for an explicit text/html", () =>
        {
            const header = AcceptHeader.parse(MediaType.Html);

            expect(header.acceptsHtml()).toBe(true);
            expect(header.acceptsJson()).toBe(false);
        });

        test("all three are true under a full wildcard", () =>
        {
            const header = AcceptHeader.parse("*/*");

            expect(header.acceptsJson()).toBe(true);
            expect(header.acceptsHtml()).toBe(true);
            expect(header.acceptsXml()).toBe(true);
        });

        test("acceptsXml is true when only application/xml is present", () =>
        {
            const header = AcceptHeader.parse(MediaType.Xml);

            expect(header.acceptsXml()).toBe(true);
        });

        test("acceptsXml is true when only text/xml is present, satisfied by the text/xml arm of the union and not by application/xml", () =>
        {
            // acceptsXml is the one predicate that unions across top-level
            // types: text/xml satisfies it even though it is a different
            // top-level type from application/xml. Asserting that
            // application/xml is NOT accepted pins that the true result comes
            // from the text/xml arm of the union — without it, the test would
            // also pass if acceptsXml ignored text/xml entirely and matched
            // application/xml by accident.
            const header = AcceptHeader.parse(MediaType.XmlText);

            expect(header.acceptsXml()).toBe(true);
            expect(header.accepts("application/xml")).toBe(false);
            expect(header.accepts("text/xml")).toBe(true);
        });

        test("acceptsXml is false when neither application/xml nor text/xml is acceptable", () =>
        {
            const header = AcceptHeader.parse("application/json");

            expect(header.acceptsXml()).toBe(false);
        });

        test("Regression: acceptsXml respects a q=0 veto on both XML flavours", () =>
        {
            // Both XML media types vetoed; the cross-type union must not paper
            // over the veto by treating "matched structurally" as "accepted".
            const header = AcceptHeader.parse("*/*, application/xml;q=0, text/xml;q=0");

            expect(header.acceptsXml()).toBe(false);
        });
    });

    describe("matches() — structured suffixes (+json / +xml)", () =>
    {
        test("a generic application/json base matches a vendor +json suffix and vice versa", () =>
        {
            // Both directions: an Accept of the bare base accepts a vendor
            // type, and an Accept of the vendor type accepts the bare base.
            const baseAccept = AcceptHeader.parse("application/json");
            expect(baseAccept.accepts("application/vnd.api+json")).toBe(true);

            const vendorAccept = AcceptHeader.parse("application/vnd.api+json");
            expect(vendorAccept.accepts("application/json")).toBe(true);
        });

        test("a generic application/xml base matches a vendor +xml suffix in both directions", () =>
        {
            const baseAccept = AcceptHeader.parse("application/xml");
            expect(baseAccept.accepts("application/atom+xml")).toBe(true);

            const vendorAccept = AcceptHeader.parse("application/atom+xml");
            expect(vendorAccept.accepts("application/xml")).toBe(true);
        });

        test("two DISTINCT vendor suffixes in the same family do NOT match each other", () =>
        {
            // vnd.api+json and ld+json share family "json" but neither subtype
            // is the bare base, so the suffix bridge must not connect them.
            const apiAccept = AcceptHeader.parse("application/vnd.api+json");
            expect(apiAccept.accepts("application/ld+json")).toBe(false);

            const ldAccept = AcceptHeader.parse("application/ld+json");
            expect(ldAccept.accepts("application/vnd.api+json")).toBe(false);
        });

        test("the suffix bridge never crosses top-level types, even within the same family", () =>
        {
            // text/json's family is "json" too, but the type differs from
            // application — matches() returns early on the type mismatch, so
            // the suffix bridge must not connect application/* to text/*.
            const applicationAccept = AcceptHeader.parse("application/json");
            expect(applicationAccept.accepts("text/json")).toBe(false);

            const textAccept = AcceptHeader.parse("text/vnd.thing+json");
            expect(textAccept.accepts("application/json")).toBe(false);
        });

        test("a suffix in one family does not match a base in a different family", () =>
        {
            // application/atom+xml has family "xml"; application/json has family
            // "json" — different families, no match.
            const xmlAccept = AcceptHeader.parse("application/atom+xml");
            expect(xmlAccept.accepts("application/json")).toBe(false);
        });

        test("two non-suffixed concrete subtypes in the same type do not match each other", () =>
        {
            // application/pdf and application/json are both plain subtypes with
            // no "+"; their families are the whole subtype, which differ, so no
            // match — the suffix bridge only fires for genuine + suffixes.
            const pdfAccept = AcceptHeader.parse("application/pdf");
            expect(pdfAccept.accepts("application/json")).toBe(false);
        });
    });

    describe("Sort order — quality desc, then specificity desc, then source order", () =>
    {
        test("orders ranges by descending quality first", () =>
        {
            // Different qualities only: highest quality gets the lowest rank.
            const header = AcceptHeader.parse("text/html;q=0.2, application/json;q=0.8, application/xml;q=0.5");

            expect(header.rankOf("application/json")).toBe(0);
            expect(header.rankOf("application/xml")).toBe(1);
            expect(header.rankOf("text/html")).toBe(2);
        });

        test("breaks equal quality by descending specificity (exact beats type/* beats */*)", () =>
        {
            // All quality 1 (no q given). text/plain is exact (specificity 2),
            // text/* is a type-wildcard (1), */* is the full wildcard (0).
            // Crafted so that each offered type matches exactly one range, so
            // rankOf reads the position of that specificity tier directly.
            const header = AcceptHeader.parse("*/*, text/*, text/plain");

            expect(header.rankOf("text/plain")).toBe(0);
            // text/css is covered by text/* (rank 1) but not by text/plain.
            expect(header.rankOf("text/css")).toBe(1);
            // image/png is covered only by the full wildcard (rank 2).
            expect(header.rankOf("image/png")).toBe(2);
        });

        test("breaks equal quality AND equal specificity by source order", () =>
        {
            // Two exact ranges, same quality, same specificity (2). The earlier
            // in the header must sort earlier, so rankOf reflects source order.
            const header = AcceptHeader.parse("application/json, text/html");
            expect(header.rankOf("application/json")).toBe(0);
            expect(header.rankOf("text/html")).toBe(1);

            const reversed = AcceptHeader.parse("text/html, application/json");
            expect(reversed.rankOf("text/html")).toBe(0);
            expect(reversed.rankOf("application/json")).toBe(1);
        });

        test("quality dominates specificity in the sort (a high-quality wildcard outranks a low-quality exact type)", () =>
        {
            // */*;q=0.9 (specificity 0) must sort before text/html;q=0.1
            // (specificity 2) because quality is the primary key. image/png
            // matches only the wildcard, so its rank is 0; text/html matches
            // both ranges, and the first matching (sorted) range is the
            // wildcard at index 0.
            const header = AcceptHeader.parse("text/html;q=0.1, */*;q=0.9");

            expect(header.rankOf("image/png")).toBe(0);
            expect(header.rankOf("text/html")).toBe(0);
        });
    });

    describe("Try to break — case, parameters, duplicates and other hazards", () =>
    {
        test("media types are matched case-insensitively when the HEADER is uppercased", () =>
        {
            // The parser lowercases the header media type, so an uppercase
            // Accept still negotiates a lowercase offered type.
            const header = AcceptHeader.parse("APPLICATION/JSON");

            expect(header.accepts("application/json")).toBe(true);
            expect(header.acceptsJson()).toBe(true);
            expect(header.quality("application/json")).toBe(1);
        });

        test("media types are matched case-insensitively when the OFFERED type is uppercased", () =>
        {
            // splitMediaType lowercases the offered type, so a mixed-case
            // offer matches a lowercase header.
            const header = AcceptHeader.parse("application/json");

            expect(header.accepts("Application/Json")).toBe(true);
            expect(header.quality("APPLICATION/JSON")).toBe(1);
        });

        test("a charset parameter on the offered type is stripped before matching", () =>
        {
            // splitMediaType cuts at the first ';', so the offered type's own
            // parameters do not defeat the match.
            const header = AcceptHeader.parse("application/json");

            expect(header.accepts("application/json; charset=utf-8")).toBe(true);
            expect(header.quality("application/json;charset=utf-8")).toBe(1);
        });

        test("a charset parameter in the Accept header is ignored for matching", () =>
        {
            // The header may carry a charset; it is parsed as a parameter and
            // not part of the media range, so matching is unaffected.
            const header = AcceptHeader.parse("application/json; charset=utf-8");

            expect(header.accepts("application/json")).toBe(true);
            expect(header.quality("application/json")).toBe(1);
        });

        test("duplicate identical ranges do not change the negotiated quality", () =>
        {
            // Two identical ranges both match; the most-specific selection is
            // idempotent, so the quality is the shared value.
            const header = AcceptHeader.parse("application/json;q=0.7, application/json;q=0.7");

            expect(header.quality("application/json")).toBe(0.7);
            expect(header.accepts("application/json")).toBe(true);
        });

        test("duplicate ranges differing only by quality: the most-specific selection keeps the first in sorted order", () =>
        {
            // Both are exact application/json (specificity 2). Sorted by
            // quality desc, the q=0.9 copy is first. Because quality() only
            // replaces bestQuality on STRICTLY greater specificity, the first
            // sorted equal-specificity range wins — so 0.9, not 0.2.
            const header = AcceptHeader.parse("application/json;q=0.2, application/json;q=0.9");

            expect(header.quality("application/json")).toBe(0.9);
        });

        test("a quality factor of exactly 1 is preserved and accepted", () =>
        {
            const header = AcceptHeader.parse("application/json;q=1");

            expect(header.quality("application/json")).toBe(1);
            expect(header.accepts("application/json")).toBe(true);
        });

        test("a quality above 1 is clamped down to 1", () =>
        {
            // The parser clamps q>1 to 1; the negotiated quality must reflect
            // the clamp, not the raw value.
            const header = AcceptHeader.parse("application/json;q=5");

            expect(header.quality("application/json")).toBe(1);
        });

        test("a negative quality is clamped to 0 and therefore not accepted", () =>
        {
            // q<0 clamps to 0 in the parser, which makes the type unacceptable.
            const header = AcceptHeader.parse("application/json;q=-1");

            expect(header.quality("application/json")).toBe(0);
            expect(header.accepts("application/json")).toBe(false);
        });

        test("a non-numeric quality falls back to the default quality of 1", () =>
        {
            // NaN-valued q is treated as absent (default 1) by the parser.
            const header = AcceptHeader.parse("application/json;q=notanumber");

            expect(header.quality("application/json")).toBe(1);
            expect(header.accepts("application/json")).toBe(true);
        });

        test("a fractional quality expressed in exponential notation is parsed by Number()", () =>
        {
            // Number("1e-1") === 0.1 — a hazard for naive parseFloat-then-clamp
            // logic. The engine uses Number(), so this must resolve to 0.1.
            const header = AcceptHeader.parse("application/json;q=1e-1");

            expect(header.quality("application/json")).toBe(0.1);
        });

        test("the empty offered type matches a full wildcard but not a concrete range", () =>
        {
            // An empty offered string splits to { type: "", subtype: "" }. The
            // full wildcard matches everything (returns true on range.type
            // "*"), but a concrete range cannot match an empty type/subtype.
            const wildcard = AcceptHeader.parse("*/*");
            expect(wildcard.accepts("")).toBe(true);

            const concrete = AcceptHeader.parse("application/json");
            expect(concrete.accepts("")).toBe(false);
        });

        test("an offered type with no slash never matches a concrete range", () =>
        {
            // splitMediaType of a slash-less string yields subtype "", which
            // cannot equal a concrete subtype; only a full wildcard matches it.
            const concrete = AcceptHeader.parse("application/json");
            expect(concrete.accepts("json")).toBe(false);

            const wildcard = AcceptHeader.parse("*/*");
            expect(wildcard.accepts("json")).toBe(true);
        });

        test("a wildcard supplied as the OFFERED type does not match a concrete range", () =>
        {
            // Matching keys off the range's type/subtype, never the offered
            // side: offering */* against application/json must NOT match,
            // because the range is concrete (its type is "application", not
            // "*"). The wildcard is only meaningful coming from the Accept
            // header, not from the server's offered list.
            const header = AcceptHeader.parse("application/json");

            expect(header.accepts("*/*")).toBe(false);
            expect(header.quality("*/*")).toBe(0);
            expect(header.accepts("application/*")).toBe(false);
        });

        test("an offered type carrying a __proto__ subtype does not pollute matching", () =>
        {
            // Prototype-pollution hazard probe: a crafted offered type must be
            // treated as ordinary string data, never as a key into Object
            // prototype. It simply fails to match a concrete range.
            const header = AcceptHeader.parse("application/json");

            expect(header.accepts("application/__proto__")).toBe(false);
            expect(header.accepts("__proto__/constructor")).toBe(false);
        });

        test("whitespace around the offered type is trimmed before matching", () =>
        {
            const header = AcceptHeader.parse("application/json");

            expect(header.accepts("  application/json  ")).toBe(true);
        });

        test("a realistic browser Accept header negotiates HTML over JSON correctly", () =>
        {
            // Chrome-style header. HTML and XHTML are quality 1; application/xml
            // is 0.9; the trailing */* is 0.8. A server offering HTML and JSON
            // should serve HTML, because JSON matches only the */* tier at 0.8
            // while HTML is an exact quality-1 match.
            const header = AcceptHeader.parse(
                "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
            );

            expect(header.quality("text/html")).toBe(1);
            expect(header.quality("application/json")).toBe(0.8);
            expect(header.prefers(["application/json", "text/html"])).toBe("text/html");
        });
    });

    describe("explicitlyAccepts() — a type named itself, with a quality above zero", () =>
    {
        test.each([
            ["the type itself", "text/html", true],
            ["the type in capitals", "TEXT/HTML", true],
            ["the type among others", "application/json, text/html;q=0.1", true],
            ["the type with a parameter", "text/html;charset=utf-8", true],
            ["only a wildcard", "*/*", false],
            ["only the type's family", "text/*", false],
            ["the type refused with q=0", "text/html;q=0", false],
            ["another type", "application/xhtml+xml", false],
            ["no header", null, false],
        ] as const)("%s: %p", (_label, headerValue, isExplicit) =>
        {
            expect(AcceptHeader.parse(headerValue).explicitlyAccepts(MediaType.Html)).toBe(isExplicit);
        });
    });
});
