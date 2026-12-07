import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";

import { AdminRole } from "@voltis/modules/Auth/tests/fixtures/auth-live-app/overrides/modules/ImpersonationProbe/Domain/AdminRole";
import { ImpersonationProbeApp } from "@voltis/modules/Testing/Internal/Auth/ImpersonationProbeApp";
import type { FixtureOverride } from "@voltis/modules/Testing/Internal/Fixtures/FixtureComposer";

/**
 * The auth live suites about signing in as another user, open streams
 * and the browser client compose their app through this helper. Its
 * options are checked here without a database: each override names a
 * committed file whose header says the path it is composed at, the
 * AuthProbe module's rule and auth's settings are replaced only where
 * the helper says, and the last name it writes for an admin is the one the
 * fixture's rule reads. A path that drifted would compose an app
 * missing the module, or one whose rule lets anyone in, and the live
 * cases would fail, or pass, for the wrong reason.
 */

/** The committed file an override copies from. Fails for an override written inline. */
function copiedFrom(override: FixtureOverride | undefined): string
{
    if (override === undefined || "copyFrom" in override === false)
    {
        throw new Error("The override does not copy a committed file.");
    }

    return override.copyFrom;
}

describe("ImpersonationProbeApp", () =>
{
    test("options() name the app and leave the mailer to the log when no mailer is given", () =>
    {
        const options = ImpersonationProbeApp.options("voltis-live-example");

        expect(options.applicationName).toBe("voltis-live-example");
        expect(options.mailer).toBeNull();
    });

    test("every file composed over the fixture is a committed file whose first line names the path it is composed at", () =>
    {
        const overrides = ImpersonationProbeApp.options("voltis-live-example").extraOverrides ?? {};

        expect(Object.keys(overrides).sort()).toEqual([
            "config/http.ts",
            "modules/AuthProbe/Application/ImpersonationRule.ts",
            "modules/ImpersonationProbe/Domain/AdminRole.ts",
            "modules/ImpersonationProbe/ImpersonationProbeModule.ts",
            "modules/ImpersonationProbe/Interface/Middleware/RequireAdminMiddleware.ts",
            "modules/ImpersonationProbe/Interface/Routes/impersonation-probe.routes.ts",
        ]);

        for (const [composedAt, override] of Object.entries(overrides))
        {
            const firstLine = readFileSync(copiedFrom(override), "utf-8").split("\n")[0];

            expect(firstLine).toBe(`// Composed over \`queue-live-app\` as \`${composedAt}\`.`);
        }
    });

    test("the AuthProbe module's rule is composed from the variant that lets only an admin sign in as another user", () =>
    {
        const overrides = ImpersonationProbeApp.options("voltis-live-example").extraOverrides ?? {};

        expect(copiedFrom(overrides["modules/AuthProbe/Application/ImpersonationRule.ts"]).endsWith("/ImpersonationProbe/Application/AdminOnlyImpersonationRule.ts")).toBe(true);
    });

    test("auth's settings are the fixture's own unless the case asks for no recheck of open streams, which composes the settings without one", () =>
    {
        const rechecked = ImpersonationProbeApp.options("voltis-live-example").extraOverrides ?? {};
        const notRechecked = ImpersonationProbeApp.options("voltis-live-example", { rechecksOpenStreams: false }).extraOverrides ?? {};

        expect(rechecked["config/auth.ts"]).toBeUndefined();
        expect(readFileSync(copiedFrom(notRechecked["config/auth.ts"]), "utf-8")).toContain("streams: { recheckInterval: null }");
    });

    test("the last name setAdmin() writes for an admin is the one the fixture's rule and its admin-only route read", () =>
    {
        expect(ImpersonationProbeApp.ADMIN_LAST_NAME).toBe(AdminRole.LAST_NAME);
    });
});
