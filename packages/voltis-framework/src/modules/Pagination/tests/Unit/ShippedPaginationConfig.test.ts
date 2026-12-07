import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

/**
 * Drift guard over the REAL shipped artefacts, not a fixture: the
 * `config/pagination.ts` of the create-voltis template, which a new app
 * starts from, and the example app's.
 *
 * The file is REQUIRED: a missing or malformed `config/pagination.ts`
 * fails the boot, and the framework registers no fallback for any key.
 * So both files are held to the shape `PaginationConfigValidator`
 * accepts, by being typed against it, and the template to the values a
 * new app starts with. The example app's values are its own:
 * `System/tests/Unit/ShippedConfigSettings.test.ts` holds its file to
 * naming every setting the template's names.
 */

const repositoryRoot = new URL("../../../../../../../", import.meta.url);

function readShippedFile(repositoryRelativePath: string): string
{
    return readFileSync(fileURLToPath(new URL(repositoryRelativePath, repositoryRoot)), "utf-8");
}

const TEMPLATE_PAGINATION_CONFIG_PATH = "packages/create-voltis/template/config/pagination.ts";

const SHIPPED_PAGINATION_CONFIG_PATHS = [
    TEMPLATE_PAGINATION_CONFIG_PATH,
    "apps/example-app/config/pagination.ts",
] as const;

describe("the shipped config/pagination.ts", () => {
    test("both shipped configs are typed against PaginationConfigShape, imported from voltis/pagination", () => {
        for (const shippedPath of SHIPPED_PAGINATION_CONFIG_PATHS)
        {
            const shippedConfig = readShippedFile(shippedPath);

            expect(shippedConfig).toContain("import type { PaginationConfigShape } from 'voltis/pagination';");
            expect(shippedConfig).toContain("export const paginationConfig: PaginationConfigShape = {");
        }
    });

    test("the template writes every required key at the value a new app starts with: encrypted cursors, pages of 20, at most 100", () => {
        const templateConfig = readShippedFile(TEMPLATE_PAGINATION_CONFIG_PATH);

        expect(templateConfig).toContain("cursor: 'encrypted',");
        expect(templateConfig).toContain("defaultSize: 20,");
        expect(templateConfig).toContain("maxSize: 100,");
        expect(templateConfig).toContain("maxLinkWindow: 100,");
    });
});
