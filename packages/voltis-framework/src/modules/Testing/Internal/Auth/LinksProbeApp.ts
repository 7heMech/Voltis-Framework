import type { Application } from "@voltis/modules/System/Application";
import { AuthLiveApp } from "@voltis/modules/Testing/Internal/Auth/AuthLiveApp";
import type { ComposedAuthLiveApp } from "@voltis/modules/Testing/Internal/Auth/AuthLiveApp";
import { AuthLiveStore } from "@voltis/modules/Testing/Internal/Auth/AuthLiveStore";
import { LiveApp } from "@voltis/modules/Testing/Internal/Database/LiveApp";
import type { LiveDatabaseHarness } from "@voltis/modules/Testing/Internal/Database/LiveDatabaseHarness";
import type { FixtureOverrides } from "@voltis/modules/Testing/Internal/Fixtures/FixtureComposer";
import { LocalSmtpServer } from "@voltis/modules/Testing/Internal/Mail/LocalSmtpServer";

/** What `LinksProbeApp.serve()` may be told beyond the app's name. */
export type LinksProbeAppSettings = {
    /**
     * Whether each auth email is queued on the database connection, for
     * a worker to send. Sent inside the call that asks for it when left
     * out.
     */
    readonly queuesMail?: boolean;
};

/**
 * The auth live app `LinksProbeApp.serve()` served, with the local mail
 * server its auth mail goes to and the store over its tables.
 */
export type ServedLinksProbeApp = {
    /** The app's name in `pg_stat_activity`, which a case waits for its requests at a lock by. */
    readonly applicationName: string;
    readonly mailServer: LocalSmtpServer;
    readonly app: ComposedAuthLiveApp;
    readonly application: Application;
    readonly store: AuthLiveStore;
};

/**
 * The auth live app with the `LinksProbe` module added, which the live
 * suites of the mailed links, the verification codes and the change of
 * email address drive over a socket: its routes reach every call of
 * those flows that the fixture's `AuthProbe` module does not route. Its
 * files are committed under
 * `Auth/tests/fixtures/auth-live-app/overrides/modules/LinksProbe/`, so
 * the suites that use it name them in this one place.
 *
 * `serve()` starts a local mail server of the case's own, serves the
 * app with its auth mail sent there, and hands back the store over the
 * app's tables beside it, which is what every one of those suites
 * starts a case with.
 */
export class LinksProbeApp
{
    public static readonly displayName: string = "LinksProbeApp";

    /** The module's files, each composed at the path it is committed at under `overrides/`. */
    public static readonly MODULE_PATHS: readonly string[] = [
        "modules/LinksProbe/LinksProbeModule.ts",
        "modules/LinksProbe/Interface/Routes/links-probe.routes.ts",
    ];

    /** The module, as the overrides an `AuthLiveApp` is composed with (`AuthLiveAppOptions.extraOverrides`). */
    public static module(): FixtureOverrides
    {
        return LiveApp.overridesAtTheirPaths(LinksProbeApp.MODULE_PATHS, AuthLiveApp.OVERRIDES_BASE);
    }

    /**
     * Starts a local mail server, and serves the auth live app with the
     * module, through `AuthLiveApp.serve()`, sending its auth mail to
     * that server: inside the call that asks for it, or queued for a
     * worker with `queuesMail`. `LocalSmtpServer.installTeardown()` and
     * `LiveApp.installTeardown()` stop both after the case.
     */
    public static async serve(harness: LiveDatabaseHarness, applicationName: string, settings: LinksProbeAppSettings = {}): Promise<ServedLinksProbeApp>
    {
        const mailServer = await LocalSmtpServer.start();
        const { app, application } = await AuthLiveApp.serve(harness, {
            applicationName: applicationName,
            mailer: mailServer.mailerConfig(),
            queuesMail: settings.queuesMail === true,
            extraOverrides: LinksProbeApp.module(),
        });

        return { applicationName: applicationName, mailServer: mailServer, app: app, application: application, store: new AuthLiveStore(harness) };
    }
}
