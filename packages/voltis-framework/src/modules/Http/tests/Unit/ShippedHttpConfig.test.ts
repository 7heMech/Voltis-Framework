import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { FormMethodOverride } from "#voltis/modules/Http/FormMethodOverride";
import { JsonBodyShapeGuard } from "#voltis/modules/Http/Inputs/JsonBodyShapeGuard";
import { RequestIdPolicy } from "#voltis/modules/Http/RequestId/RequestIdPolicy";
import { SecurityHeaderStamper } from "#voltis/modules/Http/SecurityHeaders/SecurityHeaderStamper";

/**
 * Drift guard over the real shipped file a new app starts from: the
 * create-voltis template's `config/http.ts`.
 *
 * Each optional setting is written out with the value the framework
 * applies when it is left out, so a new app sees every setting it can
 * change and reads its default where it is set. The values are compared
 * with the framework's own defaults, not with literals, so a changed
 * default fails here until the template says it too. The template also
 * starts a new app from the safe choice where a setting has one: no
 * cookie left unencrypted, and the security headers on.
 *
 * `config/logging.ts` carries the other half of the request id: whether
 * log records carry it. The template's comment there points to the
 * `requestId` block.
 *
 * The example app's values are its own:
 * `System/tests/Unit/ShippedConfigSettings.test.ts` holds its file to
 * naming every setting the template's names.
 */

const repositoryRoot = new URL("../../../../../../../", import.meta.url);

const TEMPLATE_HTTP_CONFIG_PATH = "packages/create-voltis/template/config/http.ts";
const TEMPLATE_LOGGING_CONFIG_PATH = "packages/create-voltis/template/config/logging.ts";

function readShippedFile(repositoryRelativePath: string): string
{
    return readFileSync(fileURLToPath(new URL(repositoryRelativePath, repositoryRoot)), "utf-8");
}

/** The `requestId` block of a shipped `config/http.ts`, from its opening line to its closing one. */
function requestIdBlockOf(httpConfig: string): string
{
    return /\n {4}requestId: \{\n[\s\S]*?\n {4}\},\n/u.exec(httpConfig)?.[0] ?? "";
}

/** The request id comment and setting in a shipped `config/logging.ts`'s processors. */
function loggingRequestIdPartOf(loggingConfig: string): string
{
    return /\n {8}\/\*\*\n {9}\* Attaches the request's id[\s\S]*?\n {8}requestId: true,\n/u.exec(loggingConfig)?.[0] ?? "";
}

describe("the template's config/http.ts", () =>
{
    const templateConfig = readShippedFile(TEMPLATE_HTTP_CONFIG_PATH);

    test("writes the requestId block out, each setting with the default the framework applies without it", () =>
    {
        const standardPolicy = RequestIdPolicy.standard();
        const requestIdBlock = requestIdBlockOf(templateConfig);

        expect(requestIdBlock).toContain(`\n        enabled: ${standardPolicy.assignsIds},\n`);
        expect(requestIdBlock).toContain(`\n        responseHeader: ${standardPolicy.sendsResponseHeader},\n`);
        expect(requestIdBlock).toContain(`\n        errorResponses: ${standardPolicy.showsIdOnErrorResponses},\n`);
        expect(requestIdBlock).toContain("processors.requestId in config/logging.ts");
    });

    test("writes allowMethodSpoofing out with the default the framework applies without it", () =>
    {
        expect(templateConfig).toContain(`\n    allowMethodSpoofing: ${FormMethodOverride.ALLOWED_BY_DEFAULT},\n`);
    });

    test("writes the jsonBody limits out with the defaults the framework applies without them", () =>
    {
        const jsonBodyBlock = /\n {4}jsonBody: \{\n[\s\S]*?\n {4}\},\n/u.exec(templateConfig)?.[0] ?? "";

        // A number may be written with separators (`100_000`), so each is read as the number it is.
        const writtenLimit = (settingName: string): number | null =>
        {
            const written = new RegExp(`\\n {8}${settingName}: ([\\d_]+),\\n`, "u").exec(jsonBodyBlock)?.[1];

            return written === undefined ? null : Number(written.replaceAll("_", ""));
        };

        expect(writtenLimit("maxDepth")).toBe(JsonBodyShapeGuard.DEFAULT_MAX_DEPTH);
        expect(writtenLimit("maxValues")).toBe(JsonBodyShapeGuard.DEFAULT_MAX_VALUES);
    });

    test("leaves no cookie unencrypted: cookies are encrypted, and the list of names written plain is empty", () =>
    {
        expect(templateConfig).toContain("\n        encrypt: true,\n");
        expect(templateConfig).toContain("\n        except: [],\n");
    });

    test("writes the security headers out with the framework's own values", () =>
    {
        expect(templateConfig).toContain("\n        contentTypeOptions: 'nosniff',\n");
        expect(templateConfig).toContain("\n        frameOptions: 'SAMEORIGIN',\n");
        expect(templateConfig).toContain(`\n        referrerPolicy: '${SecurityHeaderStamper.withDefaultPolicy().referrerPolicy}',\n`);
        expect(templateConfig).toContain("\n        xssProtection: '0',\n");
    });

    test("the request id's setting in the template's config/logging.ts is on, with its comment pointing to the requestId block", () =>
    {
        const templateLogging = loggingRequestIdPartOf(readShippedFile(TEMPLATE_LOGGING_CONFIG_PATH));

        expect(templateLogging).toContain("is the requestId block\n         * of config/http.ts.");
        expect(templateLogging).toEndWith("\n        requestId: true,\n");
    });
});
