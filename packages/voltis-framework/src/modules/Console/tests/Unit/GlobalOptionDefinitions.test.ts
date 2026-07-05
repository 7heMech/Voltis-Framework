import { describe, expect, test } from "bun:test";

import { GlobalOptionDefinitions } from "@voltis/modules/Console/Signature/GlobalOptionDefinitions";

/**
 * The single source of truth for the framework-owned global flags.
 * `CommandSignature` consults the membership checks at declaration time
 * and the renderers read `rows()` for display, so this suite pins both
 * the exact reserved sets and the guarantee that every reserved token
 * is documented in the display rows.
 */
const reservedNames = ["help", "quiet", "no-interaction", "verbose", "ansi", "no-ansi", "version"] as const;
const reservedShortcuts = ["h", "q", "n", "v", "V"] as const;

describe("GlobalOptionDefinitions", () => {
    describe("isReservedName", () => {
        test("every global flag name is reserved: help, quiet, no-interaction, verbose, ansi, no-ansi, version", () => {
            for (const reservedName of reservedNames)
            {
                expect(GlobalOptionDefinitions.isReservedName(reservedName)).toBe(true);
            }
        });

        test("the check is case-sensitive — capitalised variants are not reserved", () => {
            expect(GlobalOptionDefinitions.isReservedName("Help")).toBe(false);
            expect(GlobalOptionDefinitions.isReservedName("HELP")).toBe(false);
            expect(GlobalOptionDefinitions.isReservedName("Version")).toBe(false);
        });

        test("shortcut letters are not reserved as names — the two sets are independent", () => {
            for (const shortcut of reservedShortcuts)
            {
                expect(GlobalOptionDefinitions.isReservedName(shortcut)).toBe(false);
            }
        });

        test("near-misses are not reserved: empty string, underscores, surrounding spaces, prefixes and dashed forms", () => {
            const nearMisses = ["", "no_interaction", " help", "help ", "helper", "--help", "vers"];

            for (const nearMiss of nearMisses)
            {
                expect(GlobalOptionDefinitions.isReservedName(nearMiss)).toBe(false);
            }
        });
    });

    describe("isReservedShortcut", () => {
        test("every global shortcut is reserved: h, q, n, v and V", () => {
            for (const reservedShortcut of reservedShortcuts)
            {
                expect(GlobalOptionDefinitions.isReservedShortcut(reservedShortcut)).toBe(true);
            }
        });

        test("case matters — only V is reserved in upper case; H, Q and N stay available", () => {
            expect(GlobalOptionDefinitions.isReservedShortcut("V")).toBe(true);
            expect(GlobalOptionDefinitions.isReservedShortcut("v")).toBe(true);
            expect(GlobalOptionDefinitions.isReservedShortcut("H")).toBe(false);
            expect(GlobalOptionDefinitions.isReservedShortcut("Q")).toBe(false);
            expect(GlobalOptionDefinitions.isReservedShortcut("N")).toBe(false);
        });

        test("near-misses are not reserved: empty string, repeated letters and dash-prefixed forms", () => {
            expect(GlobalOptionDefinitions.isReservedShortcut("")).toBe(false);
            expect(GlobalOptionDefinitions.isReservedShortcut("vv")).toBe(false);
            expect(GlobalOptionDefinitions.isReservedShortcut("-h")).toBe(false);
        });
    });

    describe("rows — the display source the renderers read", () => {
        test("exposes six rows, each with non-empty flags and description strings", () => {
            const rows = GlobalOptionDefinitions.rows();

            expect(rows).toHaveLength(6);

            for (const row of rows)
            {
                expect(row.flags.length).toBeGreaterThan(0);
                expect(row.description.length).toBeGreaterThan(0);
            }
        });

        test("every reserved shortcut is documented in some row, so the displayed set cannot drift from the reserved set", () => {
            const allFlagsText = GlobalOptionDefinitions.rows()
                .map((row) => row.flags)
                .join(" ");

            for (const reservedShortcut of reservedShortcuts)
            {
                expect(allFlagsText).toContain(`-${reservedShortcut}`);
            }
        });

        test("every long flag except verbosity is documented with its double-dash form; verbosity displays as -v|-vv|-vvv", () => {
            const allFlagsText = GlobalOptionDefinitions.rows()
                .map((row) => row.flags)
                .join(" ");

            for (const longFlagName of ["help", "quiet", "no-interaction", "ansi", "no-ansi", "version"])
            {
                expect(allFlagsText).toContain(`--${longFlagName}`);
            }

            expect(allFlagsText).toContain("-v|-vv|-vvv");
        });

        test("the help, version and quiet rows pair each shortcut with its long form", () => {
            const flagsByRow = GlobalOptionDefinitions.rows().map((row) => row.flags);

            expect(flagsByRow).toContain("-h, --help");
            expect(flagsByRow).toContain("-q, --quiet");
            expect(flagsByRow).toContain("-V, --version");
            expect(flagsByRow).toContain("-n, --no-interaction");
        });
    });
});
