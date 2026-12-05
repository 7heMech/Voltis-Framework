import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { PasswordNormalisation } from "@voltis/modules/Hashing/Internal/PasswordNormalisation";

/**
 * Drift guard over the real shipped file a new app starts from: the
 * create-voltis template's `config/hashing.ts` writes the
 * `normalisePasswords` setting out at the value an app gets without it.
 * The Hashing framework module has no `config()` hook, so the default is
 * a named constant on `PasswordNormalisation`, and this file holds the
 * two in step, so an app reading its config sees what it runs with.
 *
 * The example app's values are its own:
 * `System/tests/Unit/ShippedConfigSettings.test.ts` holds its file to
 * naming every setting the template's names.
 */

const repositoryRoot = new URL("../../../../../../../", import.meta.url);

const TEMPLATE_HASHING_CONFIG_PATH = "packages/create-voltis/template/config/hashing.ts";

function readShippedFile(repositoryRelativePath: string): string
{
    return readFileSync(fileURLToPath(new URL(repositoryRelativePath, repositoryRoot)), "utf-8");
}

/** The text written after `<settingName>: ` on its own line, up to its trailing comma. */
function writtenValueOf(shippedConfig: string, settingName: string): string
{
    const settingLine = new RegExp(`\\n\\s+${settingName}: ([^\\n]+),\\n`, "u").exec(shippedConfig);

    if (settingLine?.[1] === undefined)
    {
        throw new Error(`The shipped config/hashing.ts writes no '${settingName}' setting on a line of its own.`);
    }

    return settingLine[1];
}

describe("the template's config/hashing.ts", () =>
{
    const templateConfig = readShippedFile(TEMPLATE_HASHING_CONFIG_PATH);

    test("writes normalisePasswords out at its default, so a new app sees that passwords are normalised", () =>
    {
        expect(writtenValueOf(templateConfig, "normalisePasswords")).toBe(String(PasswordNormalisation.APPLIED_BY_DEFAULT));
    });
});
