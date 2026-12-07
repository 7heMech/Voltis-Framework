import { describe, expect, test } from "bun:test";

import { ShippedConfigFile } from "@voltis/modules/Testing/Internal/Config/ShippedConfigFile";

/**
 * Drift guard over the real shipped files: every `config/*.ts` file of
 * the create-voltis template, and the example app's file of the same
 * name.
 *
 * The template is what a new app starts from, so each framework module
 * writes its settings out there and pins their values in a test of its
 * own. The example app is the showcase, and sets its values to suit
 * what it shows. What it must not do is lose a setting: every setting
 * the template's file names, the example app's file names too, so a
 * setting added to the framework reaches both. The example app may name
 * more, and its values are never compared.
 *
 * A name inside a block of the app's own entries, such as a connection
 * or a mailer, counts like any other: the example app keeps the entries
 * the template declares, and adds its own beside them.
 */

const templateFileNames: string[] = [...ShippedConfigFile.fileNamesShippedBy(ShippedConfigFile.TEMPLATE_PATH)];

describe("the settings the shipped config files name", () =>
{
    test("the template ships config files to compare, so the cases below read a list and not nothing", () =>
    {
        expect(templateFileNames).toContain("app.ts");
        expect(templateFileNames).toContain("http.ts");
        expect(templateFileNames).toContain("session.ts");
    });

    test.each(templateFileNames)("the template's config/%s names at least one setting", (fileName) =>
    {
        expect(ShippedConfigFile.shippedBy(ShippedConfigFile.TEMPLATE_PATH, fileName).settingNames().length).toBeGreaterThan(0);
    });

    test.each(templateFileNames)("the example app ships config/%s too", (fileName) =>
    {
        expect(ShippedConfigFile.isShippedBy(ShippedConfigFile.EXAMPLE_APP_PATH, fileName)).toBe(true);
    });

    test.each(templateFileNames)("the example app's config/%s names every setting the template's does", (fileName) =>
    {
        const templateFile = ShippedConfigFile.shippedBy(ShippedConfigFile.TEMPLATE_PATH, fileName);
        const exampleAppFile = ShippedConfigFile.shippedBy(ShippedConfigFile.EXAMPLE_APP_PATH, fileName);

        expect(exampleAppFile.missingSettingNames(templateFile.settingNames())).toEqual([]);
    });
});
