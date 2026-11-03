import { describe, expect, test } from "bun:test";

import { compareByCodeUnits } from "@voltis/modules/Container/MapCompilation/Helpers/compareByCodeUnits";

/**
 * The one order the compiled class registry lists module files in and
 * module discovery sorts them by in development, so modules register,
 * run their events() hooks and boot in the same order either way. It
 * is the order of UTF-16 code units, as `<` compares strings — the same
 * on every host, unlike `localeCompare()` with no locale.
 */

describe("compareByCodeUnits", () => {
    test("upper case sorts before lower case, as code units do — where a locale-aware sort would differ", () => {
        const paths = ["modules/alpha/alphaModule.ts", "modules/Zeta/ZetaModule.ts", "modules/Beta/BetaModule.ts"];

        expect(paths.toSorted(compareByCodeUnits)).toEqual([
            "modules/Beta/BetaModule.ts",
            "modules/Zeta/ZetaModule.ts",
            "modules/alpha/alphaModule.ts",
        ]);
        expect(paths.toSorted((first, second) => first.localeCompare(second, "en"))[0]).toBe("modules/alpha/alphaModule.ts");
    });

    test("every modules/ path sorts before shared/SharedModule.ts", () => {
        expect(["shared/SharedModule.ts", "modules/Zeta/ZetaModule.ts"].toSorted(compareByCodeUnits)).toEqual([
            "modules/Zeta/ZetaModule.ts",
            "shared/SharedModule.ts",
        ]);
    });

    test("equal strings compare as 0, a prefix sorts first, and the comparison is antisymmetric", () => {
        expect(compareByCodeUnits("modules/A", "modules/A")).toBe(0);
        expect(compareByCodeUnits("modules/A", "modules/AB")).toBe(-1);
        expect(compareByCodeUnits("modules/AB", "modules/A")).toBe(1);
    });

    test("an astral character sorts by its surrogate code units, before U+FFFF, where code point order would put it after", () => {
        const astral = "😀";   // U+1F600, two code units, the first 0xD83D
        const lastBmp = "￿";

        expect(compareByCodeUnits(astral, lastBmp)).toBe(-1);
        expect([...astral].length).toBe(1);
        expect(astral.length).toBe(2);
    });
});
