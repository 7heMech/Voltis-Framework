import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { describe, expect, test } from "bun:test";

import * as paginationBarrel from "@voltis/modules/Pagination/main";
import { CursorProtection } from "@voltis/modules/Pagination/Enums/CursorProtection";
import { PaginationError } from "@voltis/modules/Pagination/Errors/PaginationError";
import { PaginationSettings } from "@voltis/modules/Pagination/PaginationSettings";
import type { Cursor, PaginationConfigShape, PaginationSettingsFields } from "@voltis/modules/Pagination/main";

describe("voltis/pagination export surface", () => {
    test("the runtime surface is EXACTLY the deliberate public API — additions and leaks both fail here", () => {
        // Type-only exports carry no runtime key; this pins every
        // VALUE the barrel ships. A new export is a public-API
        // decision and must be made here deliberately.
        expect(Object.keys(paginationBarrel).sort()).toEqual([
            "CursorProtection",
            "PaginationConfigInvalidError",
            "PaginationError",
            "PaginationSettings",
        ]);
    });

    test("the barrel re-exports the SAME classes the framework uses internally — one identity, one prototype chain", () => {
        expect(paginationBarrel.CursorProtection).toBe(CursorProtection);
        expect(paginationBarrel.PaginationError).toBe(PaginationError);
        expect(paginationBarrel.PaginationSettings).toBe(PaginationSettings);

        // A userland `catch (e) { e instanceof PaginationError }` must
        // match errors thrown by framework internals — identity, not
        // parallel copies of the class.
        expect(new paginationBarrel.PaginationConfigInvalidError("pagination.maxSize", "received 0.")).toBeInstanceOf(PaginationError);
        expect(new paginationBarrel.PaginationConfigInvalidError("pagination.maxSize", "received 0.")).toBeInstanceOf(paginationBarrel.PaginationError);
    });

    test("the as-const vocabulary ships with its exact members", () => {
        expect(paginationBarrel.CursorProtection).toEqual({ Encrypted: "encrypted", Signed: "signed", Plain: "plain" });
    });

    test("the branded cursor, the config shape and the settings fields are nameable from the barrel — and stay type-only", () => {
        // Compile-time half (held by `bun run typecheck`): the type-only
        // imports above resolve from the barrel, and the annotations
        // match the surfaces they name.
        const carriedCursor: Cursor | null = null;
        const shippedConfig: PaginationConfigShape = { cursor: "encrypted", defaultSize: 20, maxSize: 100 };
        const settingsFields: PaginationSettingsFields = { cursor: CursorProtection.Plain, defaultSize: 1, maxSize: 1 };

        expect(carriedCursor).toBeNull();
        expect(shippedConfig.maxSize).toBe(100);
        expect(new PaginationSettings(settingsFields).defaultSize).toBe(1);

        // Runtime half: a type export carries no runtime key.
        expect("Cursor" in paginationBarrel).toBe(false);
        expect("PaginationConfigShape" in paginationBarrel).toBe(false);
        expect("PaginationSettingsFields" in paginationBarrel).toBe(false);
    });

    test("internals stay internal — the validator never leaks", () => {
        expect("PaginationConfigValidator" in paginationBarrel).toBe(false);
    });

    test("package.json maps './pagination' to the module barrel, so userland 'voltis/pagination' imports resolve", () => {
        // Drift guard over the real package definition: the barrel alone
        // is unreachable from userland unless the export entry exists.
        const packageJsonPath = fileURLToPath(new URL("../../../../../package.json", import.meta.url));
        const packageDefinition = JSON.parse(readFileSync(packageJsonPath, "utf-8")) as {
            readonly exports: Record<string, string>;
        };

        expect(packageDefinition.exports["./pagination"]).toBe("./src/modules/Pagination/main.ts");
    });
});
