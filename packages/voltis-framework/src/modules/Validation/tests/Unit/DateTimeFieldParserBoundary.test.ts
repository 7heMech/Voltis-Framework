import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";

import { type IanaTimeZone, InvalidFormatError } from "voltis/datetime";

import {
    clearGlobalConfigState,
    installTestConfigRepository,
} from "@voltis/modules/Testing/Internal/Config/ConfigTestHelpers";
import { DateTimeFieldParser } from "@voltis/modules/Validation/Internal/DateTimeFieldParser";

const LONDON: IanaTimeZone = "Europe/London" as IanaTimeZone;

/**
 * This test file pins the **architectural invariant** that Validation
 * fields never reach into the DateTime module's internals directly.
 * The {@link DateTimeFieldParser} class is the single seam; every
 * other file in `Validation/` must go through it.
 *
 * The previous version of the codebase had a `DateTimeAdapter` in
 * `Validation/Internal/` that served the same role. When it was
 * removed, all five datetime field files (`InstantField`,
 * `LocalDateField`, `LocalDateTimeField`, `LocalTimeField`,
 * `ZonedDateTimeField`) silently grew direct imports from
 * `@voltis/modules/DateTime/Internal/{LuxonAdapter, FormatTokens,
 * DefaultsResolver, DefaultZoneResolver}`. Renames or restructures of
 * those internals would have forced an audit of every field file,
 * and Luxon-typed values could leak across the module boundary.
 *
 * The boundary scan below would have failed against that state. It
 * exists to make any future drift loud rather than silent.
 */

const VALIDATION_MODULE_ROOT = new URL("../../", import.meta.url).pathname;
const PARSER_FILE_RELATIVE_PATH = join("Internal", "DateTimeFieldParser.ts");

const FORBIDDEN_IMPORT_PREFIX = "@voltis/modules/DateTime/Internal/";

function collectTypeScriptFiles(directory: string): string[]
{
    const entries = readdirSync(directory);
    const files: string[] = [];

    for (const entry of entries)
    {
        const fullPath = join(directory, entry);
        const stats = statSync(fullPath);

        if (stats.isDirectory())
        {
            // Skip the tests directory — its purpose is to exercise the
            // module, including against the very internals the field
            // files are forbidden from touching. Tests intentionally
            // reach across boundaries to verify them.
            if (entry === "tests")
            {
                continue;
            }
            files.push(...collectTypeScriptFiles(fullPath));
            continue;
        }

        if (stats.isFile() && entry.endsWith(".ts"))
        {
            files.push(fullPath);
        }
    }

    return files;
}

describe("Validation → DateTime adapter boundary", () =>
{
    test("only DateTimeFieldParser is permitted to import from @voltis/modules/DateTime/Internal/*", () =>
    {
        const validationFiles = collectTypeScriptFiles(VALIDATION_MODULE_ROOT);

        // Sanity check the scanner: if the parser file itself is
        // somehow excluded (e.g. someone moves it without updating
        // this path), the test would silently pass for the wrong
        // reason. Surface that misconfiguration here.
        const parserFile = validationFiles.find((path) => path.endsWith(PARSER_FILE_RELATIVE_PATH));
        expect(parserFile).toBeDefined();

        const offenders: string[] = [];

        for (const filePath of validationFiles)
        {
            const relativePath = relative(VALIDATION_MODULE_ROOT, filePath);

            // The adapter itself is the one place permitted to reach
            // into DateTime/Internal — exclude it from the scan.
            if (relativePath === PARSER_FILE_RELATIVE_PATH)
            {
                continue;
            }

            const source = readFileSync(filePath, "utf8");

            if (source.includes(FORBIDDEN_IMPORT_PREFIX))
            {
                offenders.push(relativePath);
            }
        }

        // If this test ever fails, the fix is one of two things:
        //   1. Move the new dependency into DateTimeFieldParser and
        //      expose it as a domain-shaped method.
        //   2. If the dependency is genuinely a public DateTime
        //      concept, promote it to the `voltis/datetime` public
        //      surface and import it from there.
        // Adding the file to an exclusion list is NOT a valid fix —
        // it defeats the entire purpose of this guard.
        expect(offenders).toEqual([]);
    });
});

describe("DateTimeFieldParser — adapter contract", () =>
{
    // Every parse method routes through `resolveDefaultLocale()` (and
    // ZonedDateTime additionally through `resolveDefaultZone()`),
    // both of which read from the global config tree. The unit-test
    // runner doesn't bootstrap the full Application — install a
    // minimal config repository so the adapter doesn't fail on a
    // missing key while we exercise it directly.
    beforeAll(() =>
    {
        const repository = installTestConfigRepository();
        repository.set("app.locale", "en-GB");
        repository.set("app.timezone", "UTC");
    });

    afterAll(() =>
    {
        clearGlobalConfigState();
    });

    describe("validateFormat", () =>
    {
        test("a syntactically valid format passes through without throwing", () =>
        {
            // The supported tokens from FormatTokens are accepted —
            // the adapter doesn't re-validate, it delegates.
            expect(() => DateTimeFieldParser.validateFormat("yyyy-MM-dd")).not.toThrow();
            expect(() => DateTimeFieldParser.validateFormat("HH:mm:ss")).not.toThrow();
        });

        test("an unknown token surfaces as InvalidFormatError to the field constructor", () =>
        {
            // Field constructors call `validateFormat()` so schema-
            // authoring typos fail at boot, not on the first request.
            // The adapter preserves the public InvalidFormatError
            // contract — fields don't need to know about
            // FormatTokens at all.
            expect(() => DateTimeFieldParser.validateFormat("Q-yyyy")).toThrow(InvalidFormatError);
        });
    });

    describe("hasZoneBracket", () =>
    {
        test("matches a trailing `[IANA/Zone]` suffix and rejects non-bracket inputs", () =>
        {
            // The shape check is exposed so `ZonedDateTimeField` can
            // enforce `requireZoneSuffix` without re-deriving the
            // bracket grammar. The two parse paths (canonical ISO
            // and custom format) and the field's shape check must
            // all agree about what "has a bracket" means — pinning
            // the predicate here is the regression guard.
            expect(DateTimeFieldParser.hasZoneBracket("2024-05-09T12:00:00Z[Europe/London]")).toBe(true);
            expect(DateTimeFieldParser.hasZoneBracket("2024-05-09T12:00:00Z")).toBe(false);

            // A bracket that isn't at the end doesn't count — the
            // regex anchors to `$`.
            expect(DateTimeFieldParser.hasZoneBracket("[Europe/London]2024-05-09T12:00:00Z")).toBe(false);

            // Empty brackets aren't a valid IANA name but the shape
            // check is deliberately permissive — actual validity is
            // enforced downstream by `ZonedDateTime.assertValidZone`,
            // which the parser path runs.
            expect(DateTimeFieldParser.hasZoneBracket("2024-05-09T12:00:00Z[]")).toBe(false);
        });

        test("reads the zone name from the last `[`, so a name never holds a `[`", () =>
        {
            // The parse path cuts the suffix off at the input's last `[`,
            // so the shape check reads the name from there too. A name
            // that could hold `[` would also let the pattern retry from
            // every `[` in the input, which the backtracking suite times.
            expect(DateTimeFieldParser.hasZoneBracket("2024-05-09T12:00:00Z[a[Europe/London]")).toBe(true);
            expect(DateTimeFieldParser.hasZoneBracket("2024-05-09T12:00:00Z[Europe/London[]")).toBe(false);
        });
    });

    describe("parse methods — RangeError handling", () =>
    {
        test("an out-of-range parsed field returns null instead of throwing", () =>
        {
            // Format parsing can produce field bags that pass the
            // adapter's format check but fail the domain-object
            // constructor (e.g. February 30th, hour 25). The adapter
            // catches RangeError from those constructors and
            // returns null — the field translates that into a
            // structured validation error rather than crashing the
            // request.
            //
            // The grammar accepts `M` as a 1-or-2 digit month, so
            // "2024-13-01" parses to year=2024 month=13 day=1, which
            // then fails `LocalDate.of`.
            expect(DateTimeFieldParser.parseToLocalDate("2024-13-01", "yyyy-M-d")).toBeNull();

            // Same shape for the hour bucket — `H` accepts any
            // 1-or-2 digit number; the LocalTime constructor
            // rejects 25.
            expect(DateTimeFieldParser.parseToLocalTime("25:00:00", "H:mm:ss", "milliseconds")).toBeNull();
        });

        test("a format/input mismatch returns null", () =>
        {
            // "not a date" doesn't match the format at all — the
            // Luxon parse returns an error; the adapter maps it to
            // null without further inspection.
            expect(DateTimeFieldParser.parseToLocalDate("not a date", "yyyy-MM-dd")).toBeNull();
            expect(DateTimeFieldParser.parseToInstant("nope", "yyyy-MM-dd'T'HH:mm:ss", "milliseconds")).toBeNull();
        });
    });

    describe("parseToInstant — precision rejection", () =>
    {
        test("precision='seconds' rejects an input whose format captured a non-zero millisecond", () =>
        {
            // The format string explicitly captures milliseconds —
            // an input that supplies them must be rejected when
            // the field is locked to second precision. The same
            // contract applies on the canonical ISO path; pinning
            // both here keeps the two paths consistent.
            const withMillis = DateTimeFieldParser.parseToInstant(
                "2024-05-09T12:00:00.500",
                "yyyy-MM-dd'T'HH:mm:ss.SSS",
                "seconds"
            );
            expect(withMillis).toBeNull();

            // Without millis the same input parses cleanly — the
            // precision check is conditional on the captured value,
            // not the format string.
            const withoutMillis = DateTimeFieldParser.parseToInstant(
                "2024-05-09T12:00:00",
                "yyyy-MM-dd'T'HH:mm:ss",
                "seconds"
            );
            expect(withoutMillis).not.toBeNull();
        });
    });

    describe("parseToZonedDateTime — bracket-zone resolution", () =>
    {
        test("a valid `[IANA/Zone]` bracket on the input overrides the configured default zone", () =>
        {
            // The bracket-zone path is the round-trippable form
            // ZonedDateTime serialises to and back from. The adapter
            // strips the bracket from the input before handing it
            // to the format parser, then constructs the
            // ZonedDateTime in the named zone.
            const result = DateTimeFieldParser.parseToZonedDateTime(
                "2024-05-09T12:00:00[Europe/London]",
                "yyyy-MM-dd'T'HH:mm:ss"
            );

            expect(result).not.toBeNull();
            expect(result!.zone).toBe(LONDON);
        });

        test("a non-canonical-case bracket zone is rejected", () =>
        {
            // The `IanaTimeZone` brand contract is canonical-case
            // only. `[europe/london]` is a sneaky failure mode —
            // it looks valid but the zone resolver would otherwise
            // produce a `ZonedDateTime` carrying a non-canonical
            // brand. The adapter routes through
            // `ZonedDateTime.assertValidZone` to enforce that.
            const result = DateTimeFieldParser.parseToZonedDateTime(
                "2024-05-09T12:00:00[europe/london]",
                "yyyy-MM-dd'T'HH:mm:ss"
            );

            expect(result).toBeNull();
        });

        test("an unknown bracket zone is rejected", () =>
        {
            const result = DateTimeFieldParser.parseToZonedDateTime(
                "2024-05-09T12:00:00[Mars/Olympus]",
                "yyyy-MM-dd'T'HH:mm:ss"
            );

            expect(result).toBeNull();
        });
    });
});
