import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

/**
 * Drift guard over the REAL shipped artefacts, not a fixture: the
 * create-voltis template is the canonical userland blueprint and the
 * example-app is its populated expression, and `config/pagination.ts`
 * is maintained byte-identical between the two.
 *
 * The parity matters because the file is REQUIRED: a missing or
 * malformed `config/pagination.ts` fails the boot, so the copy a new
 * app is scaffolded from and the copy the showcase app boots with must
 * be the same file — a fork would let one of them drift from the shape
 * `PaginationConfigValidator` accepts while the other keeps it.
 */

const repositoryRoot = new URL("../../../../../../../", import.meta.url);

function readShippedFile(repositoryRelativePath: string): string
{
    return readFileSync(fileURLToPath(new URL(repositoryRelativePath, repositoryRoot)), "utf-8");
}

const SHIPPED_PAGINATION_CONFIG_PATHS = [
    "packages/create-voltis/template/config/pagination.ts",
    "apps/example-app/config/pagination.ts",
] as const;

describe("shipped pagination config parity", () => {
    test("the template's config/pagination.ts and the example-app's are byte-identical", () => {
        const [templateConfig, exampleAppConfig] = SHIPPED_PAGINATION_CONFIG_PATHS.map(readShippedFile);

        expect(exampleAppConfig).toBe(templateConfig);
    });

    test("both shipped configs are typed against PaginationConfigShape from voltis/pagination and carry every required key", () => {
        // The parity check alone would stay green if BOTH copies lost a
        // key together; this pins the shape the framework requires
        // surviving in the shipped artefacts, and the one import path.
        for (const shippedPath of SHIPPED_PAGINATION_CONFIG_PATHS)
        {
            const shippedConfig = readShippedFile(shippedPath);

            expect(shippedConfig).toContain("import type { PaginationConfigShape } from 'voltis/pagination';");
            expect(shippedConfig).toContain("export const paginationConfig: PaginationConfigShape = {");
            expect(shippedConfig).toContain("cursor: 'encrypted',");
            expect(shippedConfig).toContain("defaultSize: 20,");
            expect(shippedConfig).toContain("maxSize: 100,");
            expect(shippedConfig).toContain("maxLinkWindow: 100,");
        }
    });
});
