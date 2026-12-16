import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { UnhandledRejectionPolicyResolver } from "#voltis/modules/System/Config/UnhandledRejectionPolicyResolver";
import { UnhandledRejectionPolicy } from "#voltis/modules/System/Enums/UnhandledRejectionPolicy";

/**
 * Drift guard over the real shipped `config/app.ts` files, for the
 * settings the System module reads that have a framework default. The
 * template is what a new app starts from, so it writes each such setting
 * out at the framework's default: a new app sees the setting and gets the
 * value it would get without it. The example app may choose its own
 * value, but only one the framework accepts, or the showcase would fail
 * to boot.
 *
 * `System/tests/Unit/ShippedConfigSettings.test.ts` holds the example app
 * to naming every setting the template names.
 */

const repositoryRoot = new URL("../../../../../../../", import.meta.url);

const TEMPLATE_APP_CONFIG_PATH = "packages/create-voltis/template/config/app.ts";
const EXAMPLE_APP_CONFIG_PATH = "apps/example-app/config/app.ts";

function readShippedFile(repositoryRelativePath: string): string
{
    return readFileSync(fileURLToPath(new URL(repositoryRelativePath, repositoryRoot)), "utf-8");
}

/** The string literal written as `unhandledRejections`, on a line of its own, without its quotes. */
function unhandledRejectionsWrittenIn(repositoryRelativePath: string): string
{
    const settingLine = /\n\s+unhandledRejections: (['"])([^'"]*)\1,\n/u.exec(readShippedFile(repositoryRelativePath));

    if (settingLine?.[2] === undefined)
    {
        throw new Error(`${repositoryRelativePath} writes no 'unhandledRejections' setting as a string on a line of its own.`);
    }

    return settingLine[2];
}

describe("the shipped config/app.ts files", () =>
{
    test("the template writes 'unhandledRejections' out at the framework's default", () =>
    {
        expect(unhandledRejectionsWrittenIn(TEMPLATE_APP_CONFIG_PATH)).toBe(UnhandledRejectionPolicyResolver.DEFAULT_POLICY);
    });

    test("the example app writes 'unhandledRejections' as a policy the framework accepts", () =>
    {
        const acceptedPolicies: readonly string[] = Object.values(UnhandledRejectionPolicy);

        expect(acceptedPolicies).toContain(unhandledRejectionsWrittenIn(EXAMPLE_APP_CONFIG_PATH));
    });
});
