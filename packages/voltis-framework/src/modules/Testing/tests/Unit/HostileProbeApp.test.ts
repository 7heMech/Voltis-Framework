import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";

import { AuthLiveApp } from "@voltis/modules/Testing/Internal/Auth/AuthLiveApp";
import { HostileProbeApp } from "@voltis/modules/Testing/Internal/Auth/HostileProbeApp";
import { LiveApp } from "@voltis/modules/Testing/Internal/Database/LiveApp";
import { LocalSmtpServer } from "@voltis/modules/Testing/Internal/Mail/LocalSmtpServer";

/**
 * The options the live suites of hostile requests and of the secrets
 * sweep compose their app with, checked here with no app served:
 * serving it is exercised by those suites. A module file left out, or
 * composed somewhere other than the path its header names, would leave
 * a route missing from both suites' apps; a mailer dropped would send
 * their mail nowhere they could read it, and auth mail left unqueued
 * would never reach the sweep's worker.
 */

/** The `HostileProbe` module's committed files, each composed at the path it is committed at. */
const MODULE_FILES: readonly string[] = [
    "modules/HostileProbe/HostileProbeModule.ts",
    "modules/HostileProbe/Interface/Routes/hostile-probe.routes.ts",
];

describe("HostileProbeApp", () =>
{
    test("options() name the app, leave the mailer to the log when no mailer is given, and send auth mail inside the call that asks for it", () =>
    {
        const options = HostileProbeApp.options("voltis-live-example");

        expect([options.applicationName, options.mailer, options.queuesMail]).toEqual(["voltis-live-example", null, false]);
    });

    test("options() hand on the mailer a case gives, and queue auth mail when the case asks", async () =>
    {
        const mailer = await LocalSmtpServer.closedPortMailerConfig();
        const options = HostileProbeApp.options("voltis-live-example", { mailer: mailer, queuesMail: true });

        expect(options.mailer).toBe(mailer);
        expect(options.queuesMail).toBe(true);
    });

    test("options() compose the HostileProbe module's committed files over the fixture's, each at the path it is committed at, and no other", () =>
    {
        expect(HostileProbeApp.options("voltis-live-example").extraOverrides)
            .toEqual(LiveApp.overridesAtTheirPaths(MODULE_FILES, AuthLiveApp.OVERRIDES_BASE));
    });

    test("every file composed opens with the composed-over header naming the path it is composed at", () =>
    {
        for (const composedAt of MODULE_FILES)
        {
            const [headerLine] = readFileSync(LiveApp.overridePath(composedAt, AuthLiveApp.OVERRIDES_BASE), "utf-8").split("\n");

            expect(headerLine).toBe(`// Composed over \`queue-live-app\` as \`${composedAt}\`.`);
        }
    });
});
