import type { SmtpMailerConfig } from "#voltis/modules/Mail/Config/MailConfig";
import { AuthLiveApp } from "#voltis/modules/Testing/Internal/Auth/AuthLiveApp";
import type { AuthLiveAppOptions } from "#voltis/modules/Testing/Internal/Auth/AuthLiveApp";
import { LiveApp } from "#voltis/modules/Testing/Internal/Database/LiveApp";
import type { LiveDatabaseHarness } from "#voltis/modules/Testing/Internal/Database/LiveDatabaseHarness";
import type { FixtureOverrides } from "#voltis/modules/Testing/Internal/Fixtures/FixtureComposer";

/** What a case states about the app beyond its name; each is the fixture's own when left out. */
export type ImpersonationProbeAppSettings = {
    /**
     * The mailer every auth email is sent through, from
     * `LocalSmtpServer.mailerConfig()`, or `null` (the default) for a
     * `log` mailer, for a case that reads no mail.
     */
    readonly mailer?: SmtpMailerConfig | null;

    /**
     * Whether open streams are rechecked every second, as the fixture's
     * settings have it (the default), or not at all, for a case that
     * must see a stream ended by its own process alone.
     */
    readonly rechecksOpenStreams?: boolean;
};

/**
 * The auth live app as the live suites about signing in as another
 * user, open streams and the browser client compose it: the auth live
 * fixture with the `ImpersonationProbe` module added, from
 * `Auth/tests/fixtures/auth-live-app/overrides/modules/ImpersonationProbe/`.
 * Those suites share one set of routes and one notion of an admin, so
 * the files the module is composed from, and how a case makes a user an
 * admin, are kept here once.
 *
 * Over the fixture's own files go the module's (its routes and its
 * admin-only middleware), a rule that lets only an admin sign in as
 * another user, composed in place of the AuthProbe module's rule file,
 * and HTTP settings with method spoofing on. A case
 * that must see a stream ended by its own process alone composes auth's
 * settings with no recheck of open streams too. An admin is a user
 * whose stored last name is `ADMIN_LAST_NAME`, which `setAdmin()`
 * writes into the users row, as an operator would.
 */
export class ImpersonationProbeApp
{
    public static readonly displayName: string = "ImpersonationProbeApp";

    /** The last name the fixture's rule and its admin-only route read as an admin's. */
    public static readonly ADMIN_LAST_NAME: string = "Admin";

    /** Where the fixture's override files are committed, by the path each is composed at. */
    private static readonly COMPOSED_FROM: Readonly<Record<string, string>> = {
        "modules/ImpersonationProbe/ImpersonationProbeModule.ts": "modules/ImpersonationProbe/ImpersonationProbeModule.ts",
        "modules/ImpersonationProbe/Domain/AdminRole.ts": "modules/ImpersonationProbe/Domain/AdminRole.ts",
        "modules/ImpersonationProbe/Interface/Middleware/RequireAdminMiddleware.ts":
            "modules/ImpersonationProbe/Interface/Middleware/RequireAdminMiddleware.ts",
        "modules/ImpersonationProbe/Interface/Routes/impersonation-probe.routes.ts":
            "modules/ImpersonationProbe/Interface/Routes/impersonation-probe.routes.ts",
        "modules/AuthProbe/Application/ImpersonationRule.ts": "modules/ImpersonationProbe/Application/AdminOnlyImpersonationRule.ts",
        "config/http.ts": "modules/ImpersonationProbe/http-with-method-spoofing.ts",
    };

    /** Where auth's settings with no recheck of open streams are committed, composed at `config/auth.ts`. */
    private static readonly SETTINGS_WITHOUT_STREAM_RECHECK: string = "modules/ImpersonationProbe/auth-without-stream-recheck.ts";

    /**
     * What `AuthLiveApp.compose()`, `boot()` and `serve()` take for the
     * app: its name in `pg_stat_activity`, the mailer its auth emails
     * are sent through, and the module's files over the fixture's.
     */
    public static options(applicationName: string, settings: ImpersonationProbeAppSettings = {}): AuthLiveAppOptions
    {
        return {
            applicationName: applicationName,
            mailer: settings.mailer ?? null,
            extraOverrides: ImpersonationProbeApp.overrides(settings.rechecksOpenStreams ?? true),
        };
    }

    /** The files composed over the auth live fixture, each from where it is committed. */
    private static overrides(rechecksOpenStreams: boolean): FixtureOverrides
    {
        const composedFrom: Readonly<Record<string, string>> = rechecksOpenStreams
            ? ImpersonationProbeApp.COMPOSED_FROM
            : { ...ImpersonationProbeApp.COMPOSED_FROM, "config/auth.ts": ImpersonationProbeApp.SETTINGS_WITHOUT_STREAM_RECHECK };

        return Object.fromEntries(
            Object.entries(composedFrom).map(([composedAt, committedAt]) =>
            {
                return [composedAt, { copyFrom: LiveApp.overridePath(committedAt, AuthLiveApp.OVERRIDES_BASE) }];
            })
        );
    }

    /**
     * Makes the user whose id is `userId` an admin, or no longer one, by
     * writing their stored last name in the harness's users table.
     */
    public static async setAdmin(harness: LiveDatabaseHarness, userId: string, isAdmin: boolean): Promise<void>
    {
        const result = await harness.adminExecute(
            `update ${harness.qualifiedName("users")} set last_name = $2 where id::text = $1`,
            [userId, isAdmin ? ImpersonationProbeApp.ADMIN_LAST_NAME : null]
        );

        if (result.affectedCount !== 1)
        {
            throw new Error(`ImpersonationProbeApp.setAdmin() found no user ${userId} to change.`);
        }
    }
}
