import { describe, expect, test } from "bun:test";

import { InvalidFormatError } from "@voltis/modules/DateTime/Errors/InvalidFormatError";
import { FormatTokens, type FormatSegment } from "@voltis/modules/DateTime/Internal/FormatTokens";

describe("FormatTokens.validate — accepted token grammar", () =>
{
    test("each documented token tokenises to a single { kind: 'token' } segment of itself", () =>
    {
        // Regression: an earlier version of this test only asserted
        // that `validate(token)` did not throw. That left a gap — a
        // token that accidentally fell through to the literal branch
        // (or was split across multiple segments) would still pass
        // `validate()` because the tokeniser would consume the string
        // somehow, just with the wrong semantics. Switching to
        // `tokenise()` and asserting the segment shape directly pins
        // the contract: every documented token, in isolation, must
        // produce exactly one token segment carrying its own name.
        for (const token of Object.keys(FormatTokens.DEFINITIONS))
        {
            const segments = FormatTokens.tokenise(token);

            expect(segments).toEqual([{ kind: "token", value: token }]);
        }
    });

    test("longest-match prefers the longer family member (every token family with multiple lengths)", () =>
    {
        // Regression: the previous version of this test only covered
        // the four families whose longest member is 3-4 chars (`MMMM`,
        // `EEEE`, `yyyy`, `XXX`, `SSS`). It silently omitted every
        // two-vs-one family: `HH/H`, `hh/h`, `mm/m`, `ss/s`, `dd/d`,
        // `MM/M`. Those are the cases most likely to regress if the
        // sort order of `TOKEN_NAMES_LONGEST_FIRST` ever drifts —
        // shorter and longer members of the family are the same letter,
        // so misordering produces a token that *looks* valid but means
        // something different.
        //
        // The check now enumerates the longest member of every family
        // with multiple lengths explicitly. The `M` family covers four
        // widths (`MMMM`, `MMM`, `MM`, `M`); the others are pairs.
        const longestInEachFamily = [
            // 4-character — the widest tokens, called out in the original
            "yyyy",
            "MMMM",
            "EEEE",
            // 3-character
            "MMM",
            "EEE",
            "XXX",
            "SSS",
            // 2-character — the six two-vs-one families most vulnerable
            // to sort-comparator regressions (longer/shorter share a letter)
            "yy",
            "MM",
            "dd",
            "HH",
            "hh",
            "mm",
            "ss",
            "xx",
        ];

        for (const token of longestInEachFamily)
        {
            const segments = FormatTokens.tokenise(token);

            expect(segments).toEqual([{ kind: "token", value: token }]);
        }
    });

    test("two-character tokens beat their one-character siblings", () =>
    {
        // The sort-comparator canary: if a regression placed `H`
        // before `HH` (or `m` before `mm`, etc.) in the sorted
        // longest-first table, the tokeniser would produce nonsense
        // for inputs like `'HH:mm'`. Pin each two-vs-one boundary
        // explicitly with an isolated input — these tests fail loud
        // the moment the sort comparator regresses.
        const twoVersusOneFamilies: ReadonlyArray<readonly [string, string]> = [
            ["HH", "H"],
            ["hh", "h"],
            ["mm", "m"],
            ["ss", "s"],
            ["dd", "d"],
            ["MM", "M"],
        ];

        for (const [longest, shorter] of twoVersusOneFamilies)
        {
            // The longest token must consume both characters as one
            // segment — `[HH]`, not `[H, H]`.
            expect(FormatTokens.tokenise(longest))
                .toEqual([{ kind: "token", value: longest }]);

            // The shorter sibling, in isolation, must still match
            // cleanly as itself — a regression that broke greedy
            // matching could also accidentally break the shorter
            // member by some grammar miscompilation, so pin both
            // sides of the boundary.
            expect(FormatTokens.tokenise(shorter))
                .toEqual([{ kind: "token", value: shorter }]);
        }
    });

    test("compound input across two-vs-one boundaries — `HHmm` tokenises as [HH, mm], not [H, H, m, m]", () =>
    {
        // Beyond the isolated-token check, the more realistic
        // regression shape is a compound format like `HHmm` (24-hour
        // packed time, used in e.g. military timestamps) or `MMdd`
        // (basic-format month-day). The greedy matcher must consume
        // the two-character token at each position rather than
        // falling through to one-character matches.
        expect(FormatTokens.tokenise("HHmm")).toEqual([
            { kind: "token", value: "HH" },
            { kind: "token", value: "mm" },
        ]);

        expect(FormatTokens.tokenise("MMdd")).toEqual([
            { kind: "token", value: "MM" },
            { kind: "token", value: "dd" },
        ]);

        expect(FormatTokens.tokenise("hhmmss")).toEqual([
            { kind: "token", value: "hh" },
            { kind: "token", value: "mm" },
            { kind: "token", value: "ss" },
        ]);
    });

    test("M-family four-level ladder — `MMMM` beats `MMM` beats `MM` beats `M`", () =>
    {
        // The M family is the deepest in the grammar — four widths
        // sharing a single letter. Pin every level explicitly so a
        // regression at any boundary (4-vs-3, 3-vs-2, or 2-vs-1) is
        // caught.
        expect(FormatTokens.tokenise("MMMM")).toEqual([{ kind: "token", value: "MMMM" }]);
        expect(FormatTokens.tokenise("MMM")).toEqual([{ kind: "token", value: "MMM" }]);
        expect(FormatTokens.tokenise("MM")).toEqual([{ kind: "token", value: "MM" }]);
        expect(FormatTokens.tokenise("M")).toEqual([{ kind: "token", value: "M" }]);
    });

    test("canonical ISO date format", () =>
    {
        // yyyy-MM-dd  →  three tokens, two literal hyphens
        const segments = FormatTokens.tokenise("yyyy-MM-dd");

        expect(segments).toEqual([
            { kind: "token", value: "yyyy" },
            { kind: "literal", value: "-" },
            { kind: "token", value: "MM" },
            { kind: "literal", value: "-" },
            { kind: "token", value: "dd" },
        ]);
    });

    test("canonical ISO datetime format with quoted T separator", () =>
    {
        // yyyy-MM-dd'T'HH:mm:ss.SSSXXX — the most commonly-cited
        // real-world format. The `T` is unquoted in ISO 8601 but
        // Voltis requires letters to be either tokens or quoted, so
        // userland writes 'T'.
        const segments = FormatTokens.tokenise("yyyy-MM-dd'T'HH:mm:ss.SSSXXX");

        const tokenValues = segments
            .filter((segment): segment is FormatSegment & { kind: "token" } => segment.kind === "token")
            .map((segment) => segment.value);

        expect(tokenValues).toEqual(["yyyy", "MM", "dd", "HH", "mm", "ss", "SSS", "XXX"]);

        const literalCharacters = segments
            .filter((segment): segment is FormatSegment & { kind: "literal" } => segment.kind === "literal")
            .map((segment) => segment.value)
            .join("");

        // Two date hyphens, the quoted T, two time colons, the
        // fractional-second dot — six literal characters in total.
        expect(literalCharacters).toBe("--T::.");
    });

    test("UK-style date format", () =>
    {
        const segments = FormatTokens.tokenise("dd/MM/yyyy");

        expect(segments).toEqual([
            { kind: "token", value: "dd" },
            { kind: "literal", value: "/" },
            { kind: "token", value: "MM" },
            { kind: "literal", value: "/" },
            { kind: "token", value: "yyyy" },
        ]);
    });

    test("12-hour clock with AM/PM marker", () =>
    {
        const segments = FormatTokens.tokenise("hh:mm a");

        expect(segments).toEqual([
            { kind: "token", value: "hh" },
            { kind: "literal", value: ":" },
            { kind: "token", value: "mm" },
            { kind: "literal", value: " " },
            { kind: "token", value: "a" },
        ]);
    });

    test("long-form locale-aware format (EEEE, MMMM d yyyy)", () =>
    {
        const segments = FormatTokens.tokenise("EEEE, MMMM d yyyy");

        expect(segments.filter((s) => s.kind === "token").map((s) => s.value))
            .toEqual(["EEEE", "MMMM", "d", "yyyy"]);
    });

    test("variable-width numeric tokens (M, d, H, m, s)", () =>
    {
        // The longest-match algorithm still resolves cleanly when
        // adjacent variable-width tokens are separated by punctuation.
        const segments = FormatTokens.tokenise("M/d/yyyy H:m:s");

        expect(segments.filter((s) => s.kind === "token").map((s) => s.value))
            .toEqual(["M", "d", "yyyy", "H", "m", "s"]);
    });

    test("offset variants xx and XXX are distinct tokens", () =>
    {
        expect(FormatTokens.tokenise("xx")).toEqual([{ kind: "token", value: "xx" }]);
        expect(FormatTokens.tokenise("XXX")).toEqual([{ kind: "token", value: "XXX" }]);
    });
});

describe("FormatTokens.validate — quoted literals", () =>
{
    test("simple quoted literal passes through", () =>
    {
        const segments = FormatTokens.tokenise("'at' HH:mm");

        expect(segments).toEqual([
            { kind: "literal", value: "at" },
            { kind: "literal", value: " " },
            { kind: "token", value: "HH" },
            { kind: "literal", value: ":" },
            { kind: "token", value: "mm" },
        ]);
    });

    test("doubled single quote inside a literal is an escaped apostrophe", () =>
    {
        // `'it''s'` →  literal text  it's
        const segments = FormatTokens.tokenise("'it''s' yyyy");

        expect(segments).toEqual([
            { kind: "literal", value: "it's" },
            { kind: "literal", value: " " },
            { kind: "token", value: "yyyy" },
        ]);
    });

    test("empty quoted region produces an empty literal segment", () =>
    {
        const segments = FormatTokens.tokenise("''yyyy");

        expect(segments).toEqual([
            { kind: "literal", value: "" },
            { kind: "token", value: "yyyy" },
        ]);
    });

    test("quoted region can contain token-shaped letters that are NOT interpreted", () =>
    {
        // Inside quotes, `yyyy` is just literal text, not a token.
        const segments = FormatTokens.tokenise("'yyyy is the year'");

        expect(segments).toEqual([
            { kind: "literal", value: "yyyy is the year" },
        ]);
    });
});

describe("FormatTokens.validate — rejections", () =>
{
    test("unknown single-letter token throws InvalidFormatError", () =>
    {
        // `Z` is NOT in the Voltis surface — users wanting a `Z`
        // suffix should quote it: `'Z'`, or use `XXX` for offsets.
        expect(() => FormatTokens.validate("yyyy-MM-dd'T'HH:mm:ssZ")).toThrow(InvalidFormatError);
    });

    test("unknown multi-letter run is reported as a whole sequence", () =>
    {
        try
        {
            FormatTokens.validate("yyyy-LLLL-dd");
            throw new Error("Expected InvalidFormatError");
        }
        catch (error)
        {
            expect(error).toBeInstanceOf(InvalidFormatError);
            const invalidFormat = error as InvalidFormatError;
            expect(invalidFormat.format).toBe("yyyy-LLLL-dd");
            // Message should name the offending sequence and its position.
            expect(invalidFormat.message).toContain("LLLL");
            expect(invalidFormat.message).toContain("position 5");
        }
    });

    test("sub-token sequence yyy (not a valid token) is rejected", () =>
    {
        // `yyy` is intentionally NOT a token: `yyyy` and `yy` are the
        // two supported year widths. After greedy-matching `yy`, the
        // trailing `y` is unrecognised.
        expect(() => FormatTokens.validate("yyy-MM-dd")).toThrow(InvalidFormatError);
    });

    test("sub-token sequence MMMMM (longer than longest M-token) is rejected", () =>
    {
        // `MMMM` is the longest M-token. A trailing 5th `M` must fail.
        expect(() => FormatTokens.validate("yyyy-MMMMM-dd")).toThrow(InvalidFormatError);
    });

    test("weekday family rejects E and EE — only EEE and EEEE are supported widths", () =>
    {
        // The E-family is deliberately text-only. Single `E` and `EE`
        // would naturally be numeric weekday widths (1-7 / 01-07) in a
        // Luxon-aligned grammar, but CLDR treats them as short-text
        // aliases of `EEE` instead — two ecosystems, two meanings for
        // the same character. Voltis sidesteps the ambiguity by
        // supporting only the unambiguous text widths. Users wanting
        // a numeric weekday reach for the typed `LocalDate.dayOfWeek`
        // accessor, not a format token.
        expect(() => FormatTokens.validate("E")).toThrow(InvalidFormatError);
        expect(() => FormatTokens.validate("EE")).toThrow(InvalidFormatError);

        // The two supported widths still pass, so this test pins both
        // sides of the boundary.
        expect(() => FormatTokens.validate("EEE")).not.toThrow();
        expect(() => FormatTokens.validate("EEEE")).not.toThrow();

        // And the upper bound — `EEEEE` (narrow, single-letter style)
        // is also excluded, matching the M-family upper-bound rule.
        expect(() => FormatTokens.validate("EEEEE")).toThrow(InvalidFormatError);
    });

    test("unterminated quoted literal throws with diagnostic", () =>
    {
        try
        {
            FormatTokens.validate("'unterminated");
            throw new Error("Expected InvalidFormatError");
        }
        catch (error)
        {
            expect(error).toBeInstanceOf(InvalidFormatError);
            expect((error as InvalidFormatError).message).toContain("Unterminated");
            expect((error as InvalidFormatError).message).toContain("position 0");
        }
    });

    test("error includes the offending format string", () =>
    {
        try
        {
            FormatTokens.validate("yyyy/Q");
            throw new Error("Expected InvalidFormatError");
        }
        catch (error)
        {
            const invalidFormat = error as InvalidFormatError;
            expect(invalidFormat.format).toBe("yyyy/Q");
            expect(invalidFormat.code).toBe("invalid-format");
        }
    });
});

describe("FormatTokens.validate — edge cases & adversarial inputs", () =>
{
    test("empty format string is accepted (no tokens, no literals)", () =>
    {
        expect(() => FormatTokens.validate("")).not.toThrow();
        expect(FormatTokens.tokenise("")).toEqual([]);
    });

    test("punctuation-only format produces only literal segments", () =>
    {
        const segments = FormatTokens.tokenise("---:::///");

        expect(segments.every((segment) => segment.kind === "literal")).toBe(true);
        expect(segments.length).toBe(9);
    });

    test("adjacent tokens with no separator are tokenised cleanly", () =>
    {
        // `yyyyMMdd` — packed ISO basic-format. The greedy matcher
        // must consume `yyyy`, then `MM`, then `dd` without crossing
        // boundaries.
        const segments = FormatTokens.tokenise("yyyyMMdd");

        expect(segments).toEqual([
            { kind: "token", value: "yyyy" },
            { kind: "token", value: "MM" },
            { kind: "token", value: "dd" },
        ]);
    });

    test("whitespace in the format string is preserved as literal", () =>
    {
        const segments = FormatTokens.tokenise("yyyy   MM");

        expect(segments).toEqual([
            { kind: "token", value: "yyyy" },
            { kind: "literal", value: " " },
            { kind: "literal", value: " " },
            { kind: "literal", value: " " },
            { kind: "token", value: "MM" },
        ]);
    });

    test("unicode whitespace and other non-letter characters pass through", () =>
    {
        // Em space (U+2003) and non-breaking space (U+00A0) — neither
        // are letters under the ASCII A-Z check, so both pass through
        // as literal characters.
        const segments = FormatTokens.tokenise("yyyy MM dd");

        expect(segments.filter((segment) => segment.kind === "token").map((segment) => segment.value))
            .toEqual(["yyyy", "MM", "dd"]);
    });

    test("very long format string with repeated valid tokens does not regress", () =>
    {
        // Stress test: 200 repetitions of `yyyy-MM-dd ` (33 chars × ~6
        // segments each). This shouldn't be slow and shouldn't throw.
        const longFormat = "yyyy-MM-dd ".repeat(200);

        expect(() => FormatTokens.validate(longFormat)).not.toThrow();
    });
});

describe("FormatTokens.DEFINITIONS — token table integrity", () =>
{
    test("every token has a description and an example", () =>
    {
        for (const [token, definition] of Object.entries(FormatTokens.DEFINITIONS))
        {
            expect(typeof definition.description).toBe("string");
            expect(definition.description.length).toBeGreaterThan(0);
            expect(typeof definition.example).toBe("string");
            expect(definition.example.length).toBeGreaterThan(0);
            // Cross-check: example shouldn't accidentally be the token name
            expect(definition.example).not.toBe(token);
        }
    });
});
