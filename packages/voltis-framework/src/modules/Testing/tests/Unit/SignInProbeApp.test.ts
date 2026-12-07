import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { relative as relativePath } from "node:path";

import { AuthLiveApp } from "@voltis/modules/Testing/Internal/Auth/AuthLiveApp";
import { SignInProbeApp } from "@voltis/modules/Testing/Internal/Auth/SignInProbeApp";
import { LiveApp } from "@voltis/modules/Testing/Internal/Database/LiveApp";
import { LocalSmtpServer } from "@voltis/modules/Testing/Internal/Mail/LocalSmtpServer";

/**
 * The options the sign-in live suites compose their app with, checked
 * here with no app served: serving it is exercised by those suites. A
 * module file left out of the files it composes in would leave a route
 * missing from every live app, a file composed somewhere other than the
 * path its header names would compose an app without the module, and a
 * mailer dropped would send a case's mail nowhere it could read it.
 */

/** Every file under the `SignInProbe` module's committed directory, as a path from the fixture's `overrides/`. */
function committedModuleFiles(): string[]
{
    const overridesRoot = LiveApp.overridePath("", AuthLiveApp.OVERRIDES_BASE);
    const moduleRoot = LiveApp.overridePath("modules/SignInProbe", AuthLiveApp.OVERRIDES_BASE);

    return readdirSync(moduleRoot, { recursive: true, withFileTypes: true })
        .filter((entry) => entry.isFile())
        .map((entry) => relativePath(overridesRoot, `${entry.parentPath}/${entry.name}`))
        .toSorted();
}

describe("SignInProbeApp", () =>
{
    test("options() name the app, and leave the mailer to the log when no mailer is given", () =>
    {
        const options = SignInProbeApp.options("voltis-live-example");

        expect([options.applicationName, options.mailer]).toEqual(["voltis-live-example", null]);
    });

    test("options() hand on the mailer a case gives", async () =>
    {
        const mailer = await LocalSmtpServer.closedPortMailerConfig();

        expect(SignInProbeApp.options("voltis-live-example", { mailer: mailer }).mailer).toBe(mailer);
    });

    test("options() compose in every file of the SignInProbe module the auth live fixture commits, each at the path it is committed at, and no other", () =>
    {
        const overrides = SignInProbeApp.options("voltis-live-example").extraOverrides ?? {};

        expect(Object.keys(overrides).toSorted()).toEqual(committedModuleFiles());
        expect(overrides).toEqual(LiveApp.overridesAtTheirPaths(committedModuleFiles(), AuthLiveApp.OVERRIDES_BASE));
    });

    test("every file composed opens with the composed-over header naming the path it is composed at", () =>
    {
        for (const composedAt of committedModuleFiles())
        {
            const [headerLine] = readFileSync(LiveApp.overridePath(composedAt, AuthLiveApp.OVERRIDES_BASE), "utf-8").split("\n");

            expect(headerLine).toBe(`// Composed over \`queue-live-app\` as \`${composedAt}\`.`);
        }
    });
});
