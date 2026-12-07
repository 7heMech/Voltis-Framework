import type { SmtpMailerConfig } from "@voltis/modules/Mail/Config/MailConfig";
import { AuthLiveApp } from "@voltis/modules/Testing/Internal/Auth/AuthLiveApp";
import type { AuthLiveAppOptions } from "@voltis/modules/Testing/Internal/Auth/AuthLiveApp";
import { LiveApp } from "@voltis/modules/Testing/Internal/Database/LiveApp";

/** What a case states about the app beyond its name; each is the fixture's own when left out. */
export type SignInProbeAppSettings = {
    /**
     * The mailer every auth email is sent through, from
     * `LocalSmtpServer.mailerConfig()`, or `null` (the default) for a
     * `log` mailer, for a case that reads no mail.
     */
    readonly mailer?: SmtpMailerConfig | null;
};

/**
 * The auth live app as the sign-in live suites compose it: the auth live
 * fixture with the `SignInProbe` module added, from
 * `Auth/tests/fixtures/auth-live-app/overrides/modules/SignInProbe/`.
 * Its routes hold AuthProbe's calls that sign a user in or out, change
 * a password or confirm a new address, and a read of who a request acts
 * as, at a named gate (`SignInProbeGates`), for a case to race another
 * request against, beside a sign-up that answers the whole user objects
 * and a request that gives the session a new ID. Those suites share the
 * module, so the files it is composed from are named here once, and
 * `options()` hands them to `AuthLiveApp.compose()`, `boot()` and
 * `serve()`, as every probe module's helper does.
 */
export class SignInProbeApp
{
    public static readonly displayName: string = "SignInProbeApp";

    /** The `SignInProbe` module's files, each under `Auth/tests/fixtures/auth-live-app/overrides/`. */
    private static readonly OVERRIDE_PATHS: readonly string[] = [
        "modules/SignInProbe/SignInProbeModule.ts",
        "modules/SignInProbe/Interface/Routes/sign-in-probe.routes.ts",
    ];

    /**
     * What `AuthLiveApp.compose()`, `boot()` and `serve()` take for the
     * app: its name in `pg_stat_activity`, the mailer its auth emails
     * are sent through, and the module's files over the fixture's, each
     * composed at the path it is committed at.
     */
    public static options(applicationName: string, settings: SignInProbeAppSettings = {}): AuthLiveAppOptions
    {
        return {
            applicationName: applicationName,
            mailer: settings.mailer ?? null,
            extraOverrides: LiveApp.overridesAtTheirPaths(SignInProbeApp.OVERRIDE_PATHS, AuthLiveApp.OVERRIDES_BASE),
        };
    }
}
