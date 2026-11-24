import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { FormMethodOverride } from "@voltis/modules/Http/FormMethodOverride";
import { RequestIdPolicy } from "@voltis/modules/Http/RequestId/RequestIdPolicy";
import { SecurityHeaderStamper } from "@voltis/modules/Http/SecurityHeaders/SecurityHeaderStamper";

/**
 * Drift guard over the real shipped files: the create-voltis template's
 * `config/http.ts` and the example app's. The two differ on purpose in
 * their security headers, where the example app turns on HSTS and a
 * permissions policy to show them. Everything before that block is one
 * text, kept line for line, so a setting a new app is scaffolded with
 * and the one the showcase app boots with cannot drift apart.
 *
 * Each optional setting is written out with the value the framework
 * applies when it is left out, so an app sees every setting it can
 * change and reads its default where it is set. The values are compared
 * with the framework's own defaults, not with literals, so a changed
 * default fails here until the shipped files say it too.
 *
 * `config/logging.ts` carries the other half of the request id: whether
 * log records carry it. Its comment, which points to the `requestId`
 * block, is held to the same text in both apps.
 */

const repositoryRoot = new URL("../../../../../../../", import.meta.url);

const SHIPPED_HTTP_CONFIG_PATHS: string[] = [
    "packages/create-voltis/template/config/http.ts",
    "apps/example-app/config/http.ts",
];

const SHIPPED_LOGGING_CONFIG_PATHS: string[] = [
    "packages/create-voltis/template/config/logging.ts",
    "apps/example-app/config/logging.ts",
];

/** The line the security headers block's comment starts with, where the two files part ways. */
const SECURITY_HEADERS_COMMENT = "    // Default security response headers, stamped set-if-absent on EVERY response";

function readShippedFile(repositoryRelativePath: string): string
{
    return readFileSync(fileURLToPath(new URL(repositoryRelativePath, repositoryRoot)), "utf-8");
}

/** The text of a shipped `config/http.ts` before its security headers block. */
function sharedPartOf(httpConfig: string): string
{
    const securityHeadersAt = httpConfig.indexOf(SECURITY_HEADERS_COMMENT);

    if (securityHeadersAt === -1)
    {
        throw new Error("The shipped config/http.ts has no security headers comment to split on: the guard's anchor moved.");
    }

    return httpConfig.slice(0, securityHeadersAt);
}

/** The `requestId` block of a shipped `config/http.ts`, from its opening line to its closing one. */
function requestIdBlockOf(httpConfig: string): string
{
    return /\n {4}requestId: \{\n[\s\S]*?\n {4}\},\n/u.exec(httpConfig)?.[0] ?? "";
}

/** The request id comment and setting in a shipped `config/logging.ts`'s processors. */
function loggingRequestIdPartOf(loggingConfig: string): string
{
    return /\n {8}\/\/ Attaches the request's id[\s\S]*?\n {8}requestId: true,\n/u.exec(loggingConfig)?.[0] ?? "";
}

describe("shipped HTTP config parity", () =>
{
    test("everything before the security headers block is the same text in the template and the example app", () =>
    {
        const [templateConfig, exampleAppConfig] = SHIPPED_HTTP_CONFIG_PATHS.map((path) => sharedPartOf(readShippedFile(path)));

        expect(templateConfig?.length ?? 0).toBeGreaterThan(1000);
        expect(exampleAppConfig).toBe(templateConfig ?? "");
    });

    test.each(SHIPPED_HTTP_CONFIG_PATHS)("%s writes the requestId block out, each setting with the default the framework applies without it", (shippedPath) =>
    {
        const standardPolicy = RequestIdPolicy.standard();
        const requestIdBlock = requestIdBlockOf(readShippedFile(shippedPath));

        expect(requestIdBlock).toContain(`\n        enabled: ${standardPolicy.assignsIds},\n`);
        expect(requestIdBlock).toContain(`\n        responseHeader: ${standardPolicy.sendsResponseHeader},\n`);
        expect(requestIdBlock).toContain(`\n        errorResponses: ${standardPolicy.showsIdOnErrorResponses},\n`);
        expect(requestIdBlock).toContain("processors.requestId in config/logging.ts");
    });

    test.each(SHIPPED_HTTP_CONFIG_PATHS)("%s writes allowMethodSpoofing out with the default the framework applies without it", (shippedPath) =>
    {
        expect(sharedPartOf(readShippedFile(shippedPath))).toContain(`\n    allowMethodSpoofing: ${FormMethodOverride.ALLOWED_BY_DEFAULT},\n`);
    });

    test.each(SHIPPED_HTTP_CONFIG_PATHS)("%s writes the security headers both apps share with the framework's own values", (shippedPath) =>
    {
        const shippedConfig = readShippedFile(shippedPath);

        expect(shippedConfig).toContain("\n        contentTypeOptions: 'nosniff',\n");
        expect(shippedConfig).toContain("\n        frameOptions: 'SAMEORIGIN',\n");
        expect(shippedConfig).toContain(`\n        referrerPolicy: '${SecurityHeaderStamper.withDefaultPolicy().referrerPolicy}',\n`);
        expect(shippedConfig).toContain("\n        xssProtection: '0',\n");
    });

    test("the request id's setting in config/logging.ts, with its comment pointing to the requestId block, is the same text in both apps and is on", () =>
    {
        const [templateLogging, exampleAppLogging] = SHIPPED_LOGGING_CONFIG_PATHS.map((path) => loggingRequestIdPartOf(readShippedFile(path)));

        expect(templateLogging).toContain("is the requestId block\n        // of config/http.ts.");
        expect(templateLogging).toEndWith("\n        requestId: true,\n");
        expect(exampleAppLogging).toBe(templateLogging ?? "");
    });
});
