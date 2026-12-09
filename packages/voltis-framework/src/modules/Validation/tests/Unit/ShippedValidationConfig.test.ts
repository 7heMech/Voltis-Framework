import { describe, expect, test } from "bun:test";

import { DEFAULT_MAX_STRING_LENGTH } from "@voltis/modules/Validation/Internal/GlobalValidationConfigAccessor";

/**
 * Drift guard over the real shipped artefacts, not a fixture: the
 * `config/validation.ts` of the create-voltis template, which a new app
 * starts from, and the example app's. `maxStringLength` is optional, so
 * the framework's default and the template's written-out value could
 * drift apart unseen; this file holds the template to the framework's
 * defaults, so a new app reads in its own file the ceiling it would get
 * with the setting left out. `System/tests/Unit/ShippedConfigSettings.test.ts`
 * holds the example app to naming every setting the template names.
 */
const repositoryRoot = new URL("../../../../../../../", import.meta.url);

async function readShippedValidationConfig(repositoryRelativePath: string): Promise<Record<string, unknown>>
{
    const shippedModule = await import(new URL(repositoryRelativePath, repositoryRoot).href) as { validationConfig: Record<string, unknown> };

    return shippedModule.validationConfig;
}

describe("the shipped config/validation.ts", () => {
    test("the template writes maxStringLength out at the framework's default, 65,536", async () => {
        const templateConfig = await readShippedValidationConfig("packages/create-voltis/template/config/validation.ts");

        expect(templateConfig["maxStringLength"]).toBe(DEFAULT_MAX_STRING_LENGTH);
        expect(templateConfig["maxStringLength"]).toBe(65_536);
    });

    test("the template writes maxArrayItems out at 1,000", async () => {
        const templateConfig = await readShippedValidationConfig("packages/create-voltis/template/config/validation.ts");

        expect(templateConfig["maxArrayItems"]).toBe(1_000);
    });

    test("the example app sets a maxStringLength the boot accepts: a whole number, at least 1", async () => {
        const exampleAppConfig = await readShippedValidationConfig("apps/example-app/config/validation.ts");

        expect(Number.isSafeInteger(exampleAppConfig["maxStringLength"])).toBe(true);
        expect(exampleAppConfig["maxStringLength"] as number).toBeGreaterThanOrEqual(1);
    });
});
