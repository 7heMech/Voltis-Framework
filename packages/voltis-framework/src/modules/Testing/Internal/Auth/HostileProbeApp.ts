import type { SmtpMailerConfig } from "@voltis/modules/Mail/Config/MailConfig";
import { AuthLiveApp } from "@voltis/modules/Testing/Internal/Auth/AuthLiveApp";
import type { AuthLiveAppOptions } from "@voltis/modules/Testing/Internal/Auth/AuthLiveApp";
import { LiveApp } from "@voltis/modules/Testing/Internal/Database/LiveApp";

/** What a case states about the app beyond its name; each is the fixture's own when left out. */
export type HostileProbeAppSettings = {
    /**
     * The mailer every auth email is sent through, from
     * `LocalSmtpServer.mailerConfig()`, or `null` (the default) for a
     * `log` mailer, for a case that reads no mail.
     */
    readonly mailer?: SmtpMailerConfig | null;

    /**
     * Whether each auth email is queued on the database connection, for
     * a worker to send. Sent inside the call that asks for it when left
     * out.
     */
    readonly queuesMail?: boolean;
};

/**
 * The auth live app as the live suites of hostile requests and of the
 * secrets sweep compose it: the auth live fixture with the
 * `HostileProbe` module added, from
 * `Auth/tests/fixtures/auth-live-app/overrides/modules/HostileProbe/`.
 * Its routes are the flows those suites run that are not a plain call of
 * auth: a sign-up that takes a last name and mails a code, an account
 * made with no password, the signed-in user read whole, a change of
 * address that hands auth the whole body, a page and a route that fail,
 * and a route the loader never runs on. Both suites share the module,
 * so the files it is composed from are named here once, and `options()`
 * hands them to `AuthLiveApp.compose()`, `boot()` and `serve()`, as
 * every probe module's helper does.
 */
export class HostileProbeApp
{
    public static readonly displayName: string = "HostileProbeApp";

    /** The `HostileProbe` module's files, each under `Auth/tests/fixtures/auth-live-app/overrides/`. */
    private static readonly OVERRIDE_PATHS: readonly string[] = [
        "modules/HostileProbe/HostileProbeModule.ts",
        "modules/HostileProbe/Interface/Routes/hostile-probe.routes.ts",
    ];

    /**
     * What `AuthLiveApp.compose()`, `boot()` and `serve()` take for the
     * app: its name in `pg_stat_activity`, the mailer its auth emails
     * are sent through, whether they are queued, and the module's files
     * over the fixture's, each composed at the path it is committed at.
     */
    public static options(applicationName: string, settings: HostileProbeAppSettings = {}): AuthLiveAppOptions
    {
        return {
            applicationName: applicationName,
            mailer: settings.mailer ?? null,
            queuesMail: settings.queuesMail === true,
            extraOverrides: LiveApp.overridesAtTheirPaths(HostileProbeApp.OVERRIDE_PATHS, AuthLiveApp.OVERRIDES_BASE),
        };
    }
}
