import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

/**
 * Drift guard over the REAL shipped artefacts, not a fixture: the
 * create-voltis template is the canonical userland blueprint and the
 * example-app is its populated expression, and `config/database.ts`
 * is maintained byte-identical between the two.
 *
 * The parity matters most for the DB_SSL_* wiring:
 * `DatabaseSsl.fromEnv()` is the fail-loud contract that a TLS
 * setting supplied via env always takes effect (certificate material without an
 * encrypting mode, or both forms of one material, fail the boot
 * instead of no-opping). A silent fork between the copies would let
 * one of them lose that wiring while the other keeps it.
 */

const repositoryRoot = new URL("../../../../../../../", import.meta.url);

function readShippedFile(repositoryRelativePath: string): string
{
    return readFileSync(fileURLToPath(new URL(repositoryRelativePath, repositoryRoot)), "utf-8");
}

const SHIPPED_DATABASE_CONFIG_PATHS = [
    "packages/create-voltis/template/config/database.ts",
    "apps/example-app/config/database.ts",
] as const;

describe("shipped database config parity", () => {
    test("the template's config/database.ts and the example-app's are byte-identical — the TLS fail-loud wiring cannot fork silently", () => {
        const [templateConfig, exampleAppConfig] = SHIPPED_DATABASE_CONFIG_PATHS.map(readShippedFile);

        expect(exampleAppConfig).toBe(templateConfig);
    });

    test("both shipped configs carry the DatabaseSsl.fromEnv wiring — ssl is never a hardcoded false in either", () => {
        // The parity check alone would stay green if BOTH copies
        // regressed to `ssl: false` together; this pins the wiring
        // itself surviving in the shipped artefacts.
        for (const shippedPath of SHIPPED_DATABASE_CONFIG_PATHS)
        {
            const shippedConfig = readShippedFile(shippedPath);

            expect(shippedConfig).toContain("ssl: DatabaseSsl.fromEnv(),");
            expect(shippedConfig).toContain("import { DatabaseSsl } from 'voltis/database';");
            expect(shippedConfig).not.toContain("ssl: false,");
        }
    });
});
