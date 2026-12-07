import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { UnitOfWorkSettings } from "@voltis/modules/Database/Orm/UnitOfWork/UnitOfWorkSettings";
import type { DatabaseOrmConfig } from "@voltis/modules/Database/main";

/**
 * Drift guard over the REAL shipped artefacts, not a fixture: the
 * `config/database.ts` of the create-voltis template, which a new app
 * starts from, and the example app's.
 *
 * Both must keep the DB_SSL_* wiring: `DatabaseSsl.fromEnv()` is the
 * fail-loud contract that a TLS setting supplied via env always takes
 * effect (certificate material without an encrypting mode, or both
 * forms of one material, fail the boot instead of no-opping). A file
 * that wrote `ssl: false` in its place would lose that contract
 * silently.
 *
 * The template also writes every orm setting out at the value the unit
 * of work applies without it. The example app's values are its own:
 * `System/tests/Unit/ShippedConfigSettings.test.ts` holds its file to
 * naming every setting the template's names.
 */

const repositoryRoot = new URL("../../../../../../../", import.meta.url);

function readShippedFile(repositoryRelativePath: string): string
{
    return readFileSync(fileURLToPath(new URL(repositoryRelativePath, repositoryRoot)), "utf-8");
}

const TEMPLATE_DATABASE_CONFIG_PATH = "packages/create-voltis/template/config/database.ts";

const SHIPPED_DATABASE_CONFIG_PATHS = [
    TEMPLATE_DATABASE_CONFIG_PATH,
    "apps/example-app/config/database.ts",
] as const;

// Every setting of the orm block, listed through a record over the
// block's keys, so a new setting does not compile here until it is
// listed.
const ORM_SETTING_LIST: Record<keyof DatabaseOrmConfig, keyof DatabaseOrmConfig> = {
    trackedObjectWarningThreshold: "trackedObjectWarningThreshold",
    warnUnstagedChangesInProduction: "warnUnstagedChangesInProduction",
};
const ORM_SETTING_NAMES: readonly (keyof DatabaseOrmConfig)[] = Object.values(ORM_SETTING_LIST);

/** The shipped `orm` block's settings, by name, each with the text written after its colon. */
function shippedOrmSettings(shippedConfig: string): ReadonlyMap<string, string>
{
    const ormBlock = /\n    orm: \{\n([\s\S]*?)\n    \},\n/.exec(shippedConfig)?.[1];

    if (ormBlock === undefined)
    {
        throw new Error("The shipped config/database.ts writes no orm block.");
    }

    return new Map([...ormBlock.matchAll(/^ {8}(\w+): ([^,\n]+),$/gm)].map((settingLine) => [settingLine[1] ?? "", settingLine[2] ?? ""]));
}

describe("the shipped config/database.ts", () => {
    test("both shipped configs carry the DatabaseSsl.fromEnv wiring — ssl is never a hardcoded false in either", () => {
        for (const shippedPath of SHIPPED_DATABASE_CONFIG_PATHS)
        {
            const shippedConfig = readShippedFile(shippedPath);

            expect(shippedConfig).toContain("ssl: DatabaseSsl.fromEnv(),");
            expect(shippedConfig).toContain("import { DatabaseSsl } from 'voltis/database';");
            expect(shippedConfig).not.toContain("ssl: false,");
        }
    });

    test("the template writes out every orm setting at the default the unit of work applies when it is absent", () => {
        // The framework module has no config() hook: a default lives in
        // a named constant where the value is read, and the template
        // writes it out so a new app sees every setting it can change.
        const ormSettings = shippedOrmSettings(readShippedFile(TEMPLATE_DATABASE_CONFIG_PATH));

        expect([...ormSettings.keys()].sort()).toEqual([...ORM_SETTING_NAMES].sort());
        expect(Number(ormSettings.get("trackedObjectWarningThreshold")?.replaceAll("_", "")))
            .toBe(UnitOfWorkSettings.DEFAULT_TRACKED_OBJECT_WARNING_THRESHOLD);
        expect(ormSettings.get("warnUnstagedChangesInProduction"))
            .toBe(String(UnitOfWorkSettings.DEFAULT_WARN_UNSTAGED_CHANGES_IN_PRODUCTION));
    });
});
