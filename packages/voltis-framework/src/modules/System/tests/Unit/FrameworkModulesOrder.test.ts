import { describe, expect, test } from "bun:test";

import { DatabaseFrameworkModule } from "@voltis/modules/Database/DatabaseFrameworkModule";
import { PaginationFrameworkModule } from "@voltis/modules/Pagination/PaginationFrameworkModule";
import { frameworkModules } from "@voltis/modules/System/FrameworkModules";

/**
 * The register-order dependency the framework module array carries,
 * pinned by class identity over the real array. Position sequences
 * register-vs-register (and boot-vs-boot) only, and is load-bearing
 * exactly where one module's `register()` reads what another's
 * produced — so the pin names the read that makes it so.
 */

function positionOf(moduleClass: abstract new (...args: never[]) => unknown): number
{
    return frameworkModules.findIndex((frameworkModule) => frameworkModule instanceof moduleClass);
}

describe("the framework module array", () => {
    test("PaginationFrameworkModule precedes DatabaseFrameworkModule — Database's register() reads the validated pagination tree", () => {
        expect(positionOf(PaginationFrameworkModule)).toBeGreaterThanOrEqual(0);
        expect(positionOf(PaginationFrameworkModule)).toBeLessThan(positionOf(DatabaseFrameworkModule));
    });

    test("DatabaseFrameworkModule is the last entry — the reverse-order shutdown pass drains its pools first, while every other module still stands", () => {
        expect(positionOf(DatabaseFrameworkModule)).toBe(frameworkModules.length - 1);
    });
});
