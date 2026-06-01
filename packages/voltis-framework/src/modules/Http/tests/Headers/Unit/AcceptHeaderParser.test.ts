import { describe, expect, test } from "bun:test";
import { AcceptHeaderParser } from "@voltis/modules/Http/Headers/AcceptHeaderParser";
import type { ParsedAcceptHeader, ParsedMediaRange } from "@voltis/modules/Http/Headers/AcceptHeaderParser";

/**
 * Convenience wrapper: every test parses through the same single-use parser
 * instance API (`new AcceptHeaderParser(raw).parse()`), so this keeps the call
 * sites readable and makes the intent — "parse this raw Accept header" — obvious.
 */
function parse(raw: string): ParsedAcceptHeader
{
    return new AcceptHeaderParser(raw).parse();
}

/**
 * Reads a parameter off a range's `parameters` map. Centralised so the proto-key
 * regression test below can prove values land on the Map without any test
 * accidentally reading off a polluted prototype instead.
 */
function parameterOf(range: ParsedMediaRange, name: string): string | undefined
{
    return range.parameters.get(name);
}

describe("AcceptHeaderParser", () =>
{
    describe("parse() - output shape", () =>
    {
        test("returns an object with a `ranges` array, each entry carrying type, subtype, quality and a parameters Map", () =>
        {
            const result = parse("application/json");

            expect(Array.isArray(result.ranges)).toBe(true);
            expect(result.ranges).toHaveLength(1);

            const range = result.ranges[0]!;

            expect(range.type).toBe("application");
            expect(range.subtype).toBe("json");
            expect(range.quality).toBe(1);
            expect(range.parameters).toBeInstanceOf(Map);
            expect(range.parameters.size).toBe(0);
        });

        test("preserves the order in which ranges appear in the header", () =>
        {
            // Negotiation downstream relies on stable ordering when qualities
            // tie, so the parser must not reorder ranges.
            const result = parse("text/html, application/json, text/plain");

            expect(result.ranges.map((range) => `${range.type}/${range.subtype}`)).toEqual([
                "text/html",
                "application/json",
                "text/plain",
            ]);
        });
    });

    describe("parse() - happy paths", () =>
    {
        test("parses a single concrete media range with no parameters", () =>
        {
            const result = parse("application/json");

            expect(result.ranges).toHaveLength(1);
            expect(result.ranges[0]).toMatchObject({ type: "application", subtype: "json", quality: 1 });
        });

        test("parses multiple comma-separated ranges into separate entries", () =>
        {
            const result = parse("text/html, application/xhtml+xml, application/xml");

            expect(result.ranges).toHaveLength(3);
            expect(result.ranges[0]).toMatchObject({ type: "text", subtype: "html" });
            expect(result.ranges[1]).toMatchObject({ type: "application", subtype: "xhtml+xml" });
            expect(result.ranges[2]).toMatchObject({ type: "application", subtype: "xml" });
        });

        test("parses the full `*/*` wildcard range", () =>
        {
            const result = parse("*/*");

            expect(result.ranges).toHaveLength(1);
            expect(result.ranges[0]).toMatchObject({ type: "*", subtype: "*", quality: 1 });
        });

        test("parses a subtype-wildcard range such as `image/*`", () =>
        {
            const result = parse("image/*");

            expect(result.ranges).toHaveLength(1);
            expect(result.ranges[0]).toMatchObject({ type: "image", subtype: "*" });
        });

        test("normalises type and subtype casing to lower case via the underlying media-type parser", () =>
        {
            // Media types are case-insensitive (RFC 9110); the underlying
            // ContentTypeHeaderParser lower-cases the whole media type, so the
            // Accept parser inherits that normalisation.
            const result = parse("Application/JSON");

            expect(result.ranges[0]).toMatchObject({ type: "application", subtype: "json" });
        });
    });

    describe("parse() - quote-aware top-level comma splitting", () =>
    {
        test("Regression: a comma inside a quoted parameter value is not treated as a range separator", () =>
        {
            // `text/plain;foo="a,b"` is ONE range whose `foo` value contains a
            // comma. A naive `split(",")` would shatter it into two broken
            // ranges. The quoted comma must stay inside the single range, and
            // the following `application/json` is the genuine second range.
            const result = parse('text/plain;foo="a,b", application/json');

            expect(result.ranges).toHaveLength(2);
            expect(result.ranges[0]).toMatchObject({ type: "text", subtype: "plain" });
            expect(parameterOf(result.ranges[0]!, "foo")).toBe("a,b");
            expect(result.ranges[1]).toMatchObject({ type: "application", subtype: "json" });
        });

        test("Regression: a backslash-escaped quote inside a quoted value does not prematurely close the quote at split level", () =>
        {
            // Input value is: foo="a\",b"  → the escaped quote is a literal `"`,
            // the quote does NOT close there, so the comma after it is still
            // inside the quoted string and must not split the range. The decoded
            // value is therefore a",b and there is exactly one extra range after.
            const result = parse('text/plain;foo="a\\",b", application/json');

            expect(result.ranges).toHaveLength(2);
            expect(parameterOf(result.ranges[0]!, "foo")).toBe('a",b');
            expect(result.ranges[1]).toMatchObject({ type: "application", subtype: "json" });
        });

        test("Regression: an escaped backslash inside a quoted value resolves to a single backslash and the closing quote still terminates the value", () =>
        {
            // Input value is: foo="a\\"  → `\\` is one literal backslash, then
            // the quote closes, then the top-level comma splits. Proves the
            // backslash-escape pair is consumed as a unit and does not swallow
            // the closing quote.
            const result = parse('text/plain;foo="a\\\\", application/json');

            expect(result.ranges).toHaveLength(2);
            expect(parameterOf(result.ranges[0]!, "foo")).toBe("a\\");
            expect(result.ranges[1]).toMatchObject({ type: "application", subtype: "json" });
        });

        test("keeps multiple quoted commas across multiple parameters within one range, then splits the genuine separator", () =>
        {
            // a/b carries two quoted params each containing a comma; neither comma
            // splits. Only the unquoted comma before c/d is a separator.
            const result = parse('a/b;x="p,q";y="r,s", c/d');

            expect(result.ranges).toHaveLength(2);
            expect(parameterOf(result.ranges[0]!, "x")).toBe("p,q");
            expect(parameterOf(result.ranges[0]!, "y")).toBe("r,s");
            expect(result.ranges[1]).toMatchObject({ type: "c", subtype: "d" });
        });

        test("splits on a comma that immediately follows a closing quote with no intervening whitespace", () =>
        {
            const result = parse('text/plain;foo="x",application/json');

            expect(result.ranges).toHaveLength(2);
            expect(parameterOf(result.ranges[0]!, "foo")).toBe("x");
            expect(result.ranges[1]).toMatchObject({ type: "application", subtype: "json" });
        });

        test("Regression: an unterminated quote does not throw and swallows the rest of the header into the open value rather than emitting phantom ranges", () =>
        {
            // Untrusted client input can carry an unbalanced quote. With the quote
            // never closing, the top-level splitter stays "inside quotes" to the end
            // of the string, so every subsequent comma is treated as quoted data and
            // no split occurs. The whole tail therefore collapses into the single
            // `foo` value of one range — the parser must not throw, must not loop,
            // and must not fabricate a spurious second range from the trailing text.
            const result = parse('text/plain;foo="a,b, application/json');

            expect(result.ranges).toHaveLength(1);
            expect(result.ranges[0]).toMatchObject({ type: "text", subtype: "plain" });
            expect(parameterOf(result.ranges[0]!, "foo")).toBe("a,b, application/json");
        });

        test("Regression: a trailing backslash at end of input (escape with nothing to escape) is consumed cleanly, leaving the preceding content as the value without hanging", () =>
        {
            // Input value is: foo="a\  — the quote never closes and the final
            // backslash has no character to escape. The underlying quoted-value
            // reader consumes the dangling backslash and stops at end of input, so
            // the resolved value is just `a`. Pins that a dangling escape at EOF
            // terminates cleanly (no infinite loop, no thrown error) and produces
            // exactly one range with the backslash dropped rather than retained.
            const result = parse('text/plain;foo="a\\');

            expect(result.ranges).toHaveLength(1);
            expect(result.ranges[0]).toMatchObject({ type: "text", subtype: "plain" });
            expect(parameterOf(result.ranges[0]!, "foo")).toBe("a");
        });
    });

    describe("parse() - malformed ranges are skipped, not thrown", () =>
    {
        test("Regression: a range with no slash is skipped and does not poison the ranges that follow it", () =>
        {
            // A stray token like `json` has no `/`. It must be silently dropped
            // (not thrown), and the valid `application/json` after it must still
            // be produced — exactly one usable range survives.
            const result = parse("json, application/json");

            expect(result.ranges).toHaveLength(1);
            expect(result.ranges[0]).toMatchObject({ type: "application", subtype: "json" });
        });

        test("never throws on a stray no-slash token; it returns a result with that token absent", () =>
        {
            expect(() => parse("garbage")).not.toThrow();
            expect(parse("garbage").ranges).toHaveLength(0);
        });

        test("skips a range with an empty subtype (trailing slash) while keeping a valid sibling range", () =>
        {
            // `application/` has an empty subtype → skipped. The skip must be
            // surgical: the valid `text/html` survives.
            const result = parse("application/, text/html");

            expect(result.ranges).toHaveLength(1);
            expect(result.ranges[0]).toMatchObject({ type: "text", subtype: "html" });
        });

        test("skips a range with an empty subtype even when it carries parameters after the slash", () =>
        {
            // Pins that the empty-subtype check fires before parameters can
            // rescue the range: `application/;q=0.5` is still skipped.
            const result = parse("application/;q=0.5");

            expect(result.ranges).toHaveLength(0);
        });

        test("skips a range with an empty type (leading slash)", () =>
        {
            const result = parse("/json");

            expect(result.ranges).toHaveLength(0);
        });

        test("skips both an empty-type and an empty-subtype range while preserving a valid range between them", () =>
        {
            const result = parse("/json, application/json, application/");

            expect(result.ranges).toHaveLength(1);
            expect(result.ranges[0]).toMatchObject({ type: "application", subtype: "json" });
        });
    });

    describe("parse() - wildcard type normalisation", () =>
    {
        test("Regression: a wildcard type with a concrete subtype (`*/json`) is normalised to the full `*/*` wildcard", () =>
        {
            // `*/json` is illegal per RFC 9110 — a wildcard type cannot carry a
            // concrete subtype. The parser defends against it by collapsing the
            // subtype to `*` rather than emitting a nonsensical range.
            const result = parse("*/json");

            expect(result.ranges).toHaveLength(1);
            expect(result.ranges[0]).toMatchObject({ type: "*", subtype: "*" });
        });

        test("normalises `*/json` regardless of subtype casing because the media type is lower-cased first", () =>
        {
            const result = parse("*/JSON");

            expect(result.ranges[0]).toMatchObject({ type: "*", subtype: "*" });
        });

        test("leaves the already-valid full wildcard `*/*` untouched", () =>
        {
            const result = parse("*/*");

            expect(result.ranges[0]).toMatchObject({ type: "*", subtype: "*" });
        });

        test("does not collapse a concrete type that happens to have a wildcard subtype (`text/*` stays `text/*`)", () =>
        {
            // The normalisation only fires for type === "*". A concrete type with
            // a wildcard subtype is perfectly legal and must be preserved.
            const result = parse("text/*");

            expect(result.ranges[0]).toMatchObject({ type: "text", subtype: "*" });
        });

        test("preserves parameters on a range whose subtype was normalised to `*`", () =>
        {
            // The subtype rewrite must not discard the parameters map.
            const result = parse("*/json;q=0.4;label=x");

            expect(result.ranges[0]).toMatchObject({ type: "*", subtype: "*", quality: 0.4 });
            expect(parameterOf(result.ranges[0]!, "label")).toBe("x");
        });
    });

    describe("parse() - whitespace and empty segments", () =>
    {
        test("trims leading and trailing whitespace around each range", () =>
        {
            const result = parse("   text/html   ,   application/json   ");

            expect(result.ranges).toHaveLength(2);
            expect(result.ranges[0]).toMatchObject({ type: "text", subtype: "html" });
            expect(result.ranges[1]).toMatchObject({ type: "application", subtype: "json" });
        });

        test("skips an empty segment produced by two adjacent commas without affecting the surrounding ranges", () =>
        {
            const result = parse("text/html, , application/json");

            expect(result.ranges).toHaveLength(2);
            expect(result.ranges[0]).toMatchObject({ type: "text", subtype: "html" });
            expect(result.ranges[1]).toMatchObject({ type: "application", subtype: "json" });
        });

        test("skips a trailing empty segment after a final comma", () =>
        {
            const result = parse("application/json,");

            expect(result.ranges).toHaveLength(1);
            expect(result.ranges[0]).toMatchObject({ type: "application", subtype: "json" });
        });

        test("returns no ranges for an empty header string", () =>
        {
            expect(parse("").ranges).toHaveLength(0);
        });

        test("returns no ranges for a header containing only whitespace", () =>
        {
            expect(parse("   ").ranges).toHaveLength(0);
        });

        test("returns no ranges for a header containing only commas", () =>
        {
            // Every segment is empty after trimming → all skipped.
            expect(parse(",,,").ranges).toHaveLength(0);
        });
    });

    describe("extractQuality() - quality factor extraction and clamping", () =>
    {
        test("defaults quality to 1 when no q parameter is present", () =>
        {
            expect(parse("application/json").ranges[0]!.quality).toBe(1);
        });

        test("preserves a valid fractional q value exactly", () =>
        {
            // 0.3 is not exactly representable in IEEE 754, but Number("0.3")
            // round-trips to the same double the test literal produces, so an
            // exact equality is the correct, non-brittle assertion here.
            expect(parse("application/json;q=0.3").ranges[0]!.quality).toBe(0.3);
        });

        test("preserves a q value of exactly 1", () =>
        {
            expect(parse("application/json;q=1").ranges[0]!.quality).toBe(1);
        });

        test("keeps a q value of exactly 0 rather than treating it as absent", () =>
        {
            // q=0 means "explicitly not acceptable" — it must be retained as 0,
            // distinct from an absent q which defaults to 1.
            expect(parse("application/json;q=0").ranges[0]!.quality).toBe(0);
        });

        test("clamps a q value above 1 down to 1", () =>
        {
            expect(parse("application/json;q=2").ranges[0]!.quality).toBe(1);
        });

        test("clamps a q value below 0 up to 0", () =>
        {
            expect(parse("application/json;q=-1").ranges[0]!.quality).toBe(0);
        });

        test("falls back to quality 1 for a non-numeric q value", () =>
        {
            // Number("high") is NaN; the parser treats an unparseable q as if it
            // were absent and defaults to full quality.
            expect(parse("application/json;q=high").ranges[0]!.quality).toBe(1);
        });

        test("reads the q value case-insensitively because the parameter name is lower-cased", () =>
        {
            // `Q=0.4` → the underlying media-type parser lower-cases parameter
            // names, so the q lookup still finds it.
            expect(parse("application/json;Q=0.4").ranges[0]!.quality).toBe(0.4);
        });
    });

    describe("extractQuality() - numeric type-domain hazards", () =>
    {
        test("Regression: an empty q value coerces to 0 (Number(\"\") === 0), not to the absent-q default of 1", () =>
        {
            // This is the subtle one: `q=` is an explicitly-present but empty
            // value. Number("") is 0 (not NaN), so the NaN→1 fallback never
            // fires and the range is treated as quality 0. Pinning this proves
            // the empty-q path is distinct from the absent-q path.
            const result = parse("application/json;q=");

            expect(result.ranges).toHaveLength(1);
            expect(result.ranges[0]!.quality).toBe(0);
        });

        test("clamps q=Infinity to 1 (Infinity is numeric, not NaN, so it takes the >1 clamp branch not the NaN→1 branch)", () =>
        {
            // Both branches happen to yield 1, so assert the surrounding range
            // is otherwise intact to be sure we exercised the clamp, not a parse
            // failure that produced no range.
            const result = parse("application/json;q=Infinity");

            expect(result.ranges).toHaveLength(1);
            expect(result.ranges[0]!.quality).toBe(1);
        });

        test("clamps q=-Infinity to 0 via the <0 branch", () =>
        {
            const result = parse("application/json;q=-Infinity");

            expect(result.ranges).toHaveLength(1);
            expect(result.ranges[0]!.quality).toBe(0);
        });

        test("Regression: q=-0 is returned as negative zero because -0 satisfies neither the <0 nor the >1 clamp", () =>
        {
            // Number("-0") is -0. The guards are `quality < 0` (false for -0) and
            // `quality > 1` (false), so the raw -0 flows straight through. This
            // pins the actual behaviour; downstream comparisons treat -0 == 0, so
            // it is harmless, but the value is genuinely -0 and the test must use
            // Object.is to detect it (toBe uses Object.is and so distinguishes it).
            const result = parse("application/json;q=-0");

            expect(result.ranges).toHaveLength(1);
            expect(Object.is(result.ranges[0]!.quality, -0)).toBe(true);
        });

        test("accepts a leading-dot fractional q value such as .5", () =>
        {
            // Number(".5") === 0.5 — JS coercion is lenient here even though a
            // strict HTTP grammar would require a leading digit.
            expect(parse("application/json;q=.5").ranges[0]!.quality).toBe(0.5);
        });

        test("treats exponential-notation q (1e0) as numeric and clamps/keeps accordingly", () =>
        {
            // Number("1e0") === 1. Documents that the lenient Number() coercion
            // accepts forms a strict q-grammar would reject; the result is still
            // clamped into [0, 1].
            expect(parse("application/json;q=1e0").ranges[0]!.quality).toBe(1);
        });

        test("treats a hex-literal q (0x1) as the number 1 via lenient Number() coercion", () =>
        {
            // Number("0x1") === 1. Not a valid HTTP q-value, but the implementation
            // uses Number() which accepts hex; this pins that actual behavior so a
            // future switch to a stricter parser is a conscious, test-breaking change.
            expect(parse("application/json;q=0x1").ranges[0]!.quality).toBe(1);
        });

        test("falls back to quality 1 for the literal string q=NaN (Number(\"NaN\") is NaN, taking the NaN->1 branch — a distinct route from a word like \"high\")", () =>
        {
            // `q=high` reaches the NaN->1 fallback because the word does not parse.
            // The literal token `NaN` reaches the SAME branch but via a different
            // coercion: Number("NaN") is the NaN value itself. Pinning both proves
            // the fallback covers every NaN-producing input, not just alphabetic
            // junk, and that a literal "NaN" is never misread as a real quality.
            const result = parse("application/json;q=NaN");

            expect(result.ranges).toHaveLength(1);
            expect(result.ranges[0]!.quality).toBe(1);
        });

        test("accepts a leading-plus-sign q value such as +0.5 via lenient Number() coercion", () =>
        {
            // Number("+0.5") === 0.5. A strict HTTP q-grammar forbids the sign, but
            // Number() accepts it; documenting the actual lenient behaviour keeps a
            // future stricter parser an intentional, test-breaking change.
            expect(parse("application/json;q=+0.5").ranges[0]!.quality).toBe(0.5);
        });

        test("Regression: an explicitly empty quoted q value (q=\"\") coerces to 0, matching the bare empty-q path", () =>
        {
            // The quoted form decodes to the empty string, so Number("") is 0 just
            // as it is for the unquoted `q=` case. Pinning this proves the quoting
            // does not change the empty-value outcome and that q="" is treated as an
            // explicit quality 0, never as an absent q defaulting to 1.
            const result = parse('application/json;q=""');

            expect(result.ranges).toHaveLength(1);
            expect(result.ranges[0]!.quality).toBe(0);
        });

        test("trims surrounding whitespace around an unquoted q value before coercion", () =>
        {
            // The underlying media-type parser trims unquoted values, so `q= 0.5 `
            // coerces from the trimmed "0.5".
            expect(parse("application/json;q= 0.5 ").ranges[0]!.quality).toBe(0.5);
        });

        test("reads a quoted q value and coerces it the same as an unquoted one", () =>
        {
            expect(parse('application/json;q="0.5"').ranges[0]!.quality).toBe(0.5);
        });

        test("uses the last q value when q is specified more than once (later parameter overwrites earlier in the map)", () =>
        {
            // The underlying parser stores parameters in a Map keyed by name, so a
            // repeated `q` overwrites; this pins which value extractQuality reads.
            const result = parse("application/json;q=0.2;q=0.8");

            expect(result.ranges[0]!.quality).toBe(0.8);
        });
    });

    describe("parse() - media parameters retained alongside q", () =>
    {
        test("retains media parameters that appear before q in the parameters map", () =>
        {
            const result = parse("application/json;version=2;q=0.5;charset=utf-8");

            const range = result.ranges[0]!;

            expect(range.quality).toBe(0.5);
            expect(parameterOf(range, "version")).toBe("2");
            expect(parameterOf(range, "charset")).toBe("utf-8");
        });

        test("keeps the q parameter itself in the parameters map (extraction does not delete it)", () =>
        {
            // extractQuality only reads q; it does not strip it. Pinning this
            // documents that the parameters map is the faithful, unfiltered set.
            const result = parse("application/json;q=0.5");

            expect(parameterOf(result.ranges[0]!, "q")).toBe("0.5");
        });

        test("lower-cases parameter names while preserving parameter value casing", () =>
        {
            // Inherited from ContentTypeHeaderParser: names are normalised, values
            // are not. Confirms the Accept parser does not re-process parameters.
            const result = parse("application/json;Version=V2");

            expect(parameterOf(result.ranges[0]!, "version")).toBe("V2");
        });
    });

    describe("parse() - security and pollution hazards", () =>
    {
        test("Regression: a `__proto__` parameter name lands on the parameters Map as data and does not pollute Object.prototype", () =>
        {
            // Header parsers are an untrusted-input boundary. Because parameters
            // are stored on a Map (not a plain object), a `__proto__` key is just
            // a normal entry — it cannot reach Object.prototype. This locks that
            // structural guarantee in place against a future refactor to a plain
            // object that would reintroduce prototype-pollution risk.
            const result = parse("application/json;__proto__=polluted;q=0.5");

            const range = result.ranges[0]!;

            expect(range.parameters.get("__proto__")).toBe("polluted");
            expect(range.quality).toBe(0.5);
            expect(({} as Record<string, unknown>).polluted).toBeUndefined();
            expect(Object.prototype.hasOwnProperty.call(Object.prototype, "polluted")).toBe(false);
        });

        test("Regression: a `constructor` parameter name lands on the Map as data without leaking `Map.prototype.constructor` and without polluting Object.prototype", () =>
        {
            // `constructor` is the second classic prototype-pollution key. Because
            // parameters live on a Map, reading `constructor` must return the
            // stored string — never the `Map.prototype.constructor` function that
            // a plain-object store could surface — and assigning it must not reach
            // Object.prototype. This pins the same structural guarantee the
            // __proto__ test locks, for the other dangerous key.
            const result = parse("application/json;constructor=x");

            const value = parameterOf(result.ranges[0]!, "constructor");

            expect(typeof value).toBe("string");
            expect(value).toBe("x");
            expect(Object.prototype.hasOwnProperty.call(Object.prototype, "x")).toBe(false);
        });

        test("does not enter catastrophic backtracking or hang on a long quoted parameter value", () =>
        {
            // The splitter and underlying parser are linear scanners; a very long
            // quoted value (with embedded commas that must NOT split) must parse
            // quickly and as a single range. This guards against any future regex
            // rewrite that could backtrack pathologically.
            const longValue = "a,".repeat(5000);
            const start = performance.now();
            const result = parse(`text/plain;foo="${longValue}", application/json`);
            const elapsedMilliseconds = performance.now() - start;

            expect(result.ranges).toHaveLength(2);
            expect(parameterOf(result.ranges[0]!, "foo")).toBe(longValue);
            expect(result.ranges[1]).toMatchObject({ type: "application", subtype: "json" });
            expect(elapsedMilliseconds).toBeLessThan(1000);
        });

        test("handles a very large number of ranges without dropping or reordering any", () =>
        {
            const rangeCount = 1000;
            const header = Array.from({ length: rangeCount }, (_, index) => `type${index}/sub${index}`).join(", ");

            const result = parse(header);

            expect(result.ranges).toHaveLength(rangeCount);
            expect(result.ranges[0]).toMatchObject({ type: "type0", subtype: "sub0" });
            expect(result.ranges[rangeCount - 1]).toMatchObject({ type: `type${rangeCount - 1}`, subtype: `sub${rangeCount - 1}` });
        });
    });

    describe("parse() - representative real-world Accept headers", () =>
    {
        test("parses a typical browser Accept header with mixed qualities and wildcards", () =>
        {
            // The canonical Chrome/Firefox-style header. Exercises subtype
            // wildcards, the full wildcard, explicit q values and default q=1
            // together in one realistic input.
            const result = parse(
                "text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8",
            );

            expect(result.ranges).toHaveLength(6);
            expect(result.ranges[0]).toMatchObject({ type: "text", subtype: "html", quality: 1 });
            expect(result.ranges[2]).toMatchObject({ type: "application", subtype: "xml", quality: 0.9 });
            expect(result.ranges[5]).toMatchObject({ type: "*", subtype: "*", quality: 0.8 });
        });

        test("parses an API-style Accept header carrying a vendor media type with a version parameter", () =>
        {
            const result = parse("application/vnd.api+json;version=1;q=0.9, application/json;q=0.8");

            expect(result.ranges).toHaveLength(2);
            expect(result.ranges[0]).toMatchObject({ type: "application", subtype: "vnd.api+json", quality: 0.9 });
            expect(parameterOf(result.ranges[0]!, "version")).toBe("1");
            expect(result.ranges[1]).toMatchObject({ type: "application", subtype: "json", quality: 0.8 });
        });
    });
});
