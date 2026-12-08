import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { LogSecretMasker } from "@voltis/modules/Logging/Masking/LogSecretMasker";

/**
 * Drift guard over the real shipped file a new app starts from: the
 * create-voltis template's `config/logging.ts` writes the masking
 * settings out at the values an app gets without them. The Logging
 * framework module has no `config()` hook, so each default is a named
 * constant on `LogSecretMasker`, and this file holds the two in step. A
 * new app must start with masking on, since a default that hid nothing
 * would leave every app unprotected until its author noticed.
 *
 * The example app's values are its own:
 * `System/tests/Unit/ShippedConfigSettings.test.ts` holds its file to
 * naming every setting the template's names.
 */

const repositoryRoot = new URL("../../../../../../../", import.meta.url);

const TEMPLATE_LOGGING_CONFIG_PATH = "packages/create-voltis/template/config/logging.ts";

function readShippedFile(repositoryRelativePath: string): string
{
    return readFileSync(fileURLToPath(new URL(repositoryRelativePath, repositoryRoot)), "utf-8");
}

/** The text of the shipped config's `masking` block, from its opening brace to the brace that closes it. */
function maskingBlockOf(shippedConfig: string): string
{
    const blockStart = shippedConfig.indexOf("\n    masking: {\n");
    const blockEnd = shippedConfig.indexOf("\n    },\n", blockStart);

    if (blockStart === -1 || blockEnd === -1)
    {
        throw new Error("The shipped config/logging.ts writes no masking block at the top level of its settings.");
    }

    return shippedConfig.slice(blockStart, blockEnd);
}

/** The names written, each in single quotes, in the list after `<settingName>: [`. */
function namesWrittenFor(maskingBlock: string, settingName: string): readonly string[]
{
    const writtenList = new RegExp(`\\n\\s+${settingName}: \\[([^\\]]*)\\]`, "u").exec(maskingBlock);

    if (writtenList?.[1] === undefined)
    {
        throw new Error(`The shipped masking block writes no '${settingName}' list.`);
    }

    return [...writtenList[1].matchAll(/'([^']*)'/gu)].map((quotedName) => quotedName[1] ?? "");
}

/** The value written after `<settingName>: ` on its own line, up to its trailing comma. */
function valueWrittenFor(maskingBlock: string, settingName: string): string
{
    const settingLine = new RegExp(`\\n\\s+${settingName}: ([^\\n\\[{]+),\\n`, "u").exec(`${maskingBlock}\n`);

    if (settingLine?.[1] === undefined)
    {
        throw new Error(`The shipped masking block writes no '${settingName}' setting on a line of its own.`);
    }

    return settingLine[1];
}

describe("the template's config/logging.ts", () =>
{
    const maskingBlock = maskingBlockOf(readShippedFile(TEMPLATE_LOGGING_CONFIG_PATH));

    test("turns masking on", () =>
    {
        expect(valueWrittenFor(maskingBlock, "enabled")).toBe("true");
    });

    test("writes fields.named out as the framework's own list, in its order", () =>
    {
        expect(namesWrittenFor(maskingBlock, "named")).toEqual([...LogSecretMasker.DEFAULT_NAMED_FIELDS]);
    });

    test("writes fields.containing out as the framework's own list", () =>
    {
        expect(namesWrittenFor(maskingBlock, "containing")).toEqual([...LogSecretMasker.DEFAULT_FIELDS_CONTAINING]);
    });

    test("writes hideSecretsInText out at the framework's default, which is on", () =>
    {
        expect(valueWrittenFor(maskingBlock, "hideSecretsInText")).toBe(String(LogSecretMasker.DEFAULT_MASKS_SECRETS_IN_TEXT));
        expect(LogSecretMasker.DEFAULT_MASKS_SECRETS_IN_TEXT).toBe(true);
    });

    test("the lists it writes build a masker, so no shipped entry is one the boot would refuse", () =>
    {
        const masker = new LogSecretMasker({
            namedFields: namesWrittenFor(maskingBlock, "named"),
            fieldsContaining: namesWrittenFor(maskingBlock, "containing"),
            masksSecretsInText: true,
        });

        expect(masker.maskRecord({ token: "tok_1", newPassword: "hunter2", note: "kept" })).toEqual({
            token: LogSecretMasker.HIDDEN_VALUE,
            newPassword: LogSecretMasker.HIDDEN_VALUE,
            note: "kept",
        });
    });
});
