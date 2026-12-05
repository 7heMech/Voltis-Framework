import type { SmtpMailerConfig } from "@voltis/modules/Mail/Config/MailConfig";
import type { Application } from "@voltis/modules/System/Application";
import { AuthLiveApp } from "@voltis/modules/Testing/Internal/Auth/AuthLiveApp";
import type { BootedAuthLiveApp } from "@voltis/modules/Testing/Internal/Auth/AuthLiveApp";
import type { SignedInLiveClient } from "@voltis/modules/Testing/Internal/Auth/SignedInLiveClient";
import { LiveApp } from "@voltis/modules/Testing/Internal/Database/LiveApp";
import type { LiveDatabaseHarness } from "@voltis/modules/Testing/Internal/Database/LiveDatabaseHarness";
import type { FixtureOverrides } from "@voltis/modules/Testing/Internal/Fixtures/FixtureComposer";
import type { SessionLiveAnswer } from "@voltis/modules/Testing/Internal/Session/SessionLiveApp";
import { SessionLiveApp } from "@voltis/modules/Testing/Internal/Session/SessionLiveApp";

/** Who a request acted as, as the `SignInProbe` module's `/whoami` answers it. */
export type SignInProbeWhoAmI = {
    readonly userId: string | null;
    readonly email: string | null;
    readonly isAuthenticated: boolean;
    readonly isImpersonating: boolean;
    readonly impersonatorEmail: string | null;
};

/**
 * The auth live app with the `SignInProbe` module added, which the
 * sign-in live suites drive over a socket: its routes change a
 * session's user, end a user's sessions, need a signed-in user or a
 * verified address, and hold a request at a named gate
 * (`SignInProbeGates`) for a case to race another request against.
 *
 * Beside serving it, this class reads who a request acted as, from the
 * module's `/whoami`: through a client's session, or through a cookie a
 * case replays as someone who copied it would.
 */
export class SignInProbeApp
{
    public static readonly displayName: string = "SignInProbeApp";

    /** The `SignInProbe` module's files, each under `Auth/tests/fixtures/auth-live-app/overrides/`. */
    public static readonly OVERRIDE_PATHS: readonly string[] = [
        "modules/SignInProbe/SignInProbeModule.ts",
        "modules/SignInProbe/Interface/Routes/sign-in-probe.routes.ts",
    ];

    /** The `SignInProbe` module's files, as overrides `AuthLiveApp` adds to the app it composes. */
    public static readonly OVERRIDES: FixtureOverrides = LiveApp.overridesAtTheirPaths(SignInProbeApp.OVERRIDE_PATHS, AuthLiveApp.OVERRIDES_BASE);

    /**
     * Serves the auth live app with the `SignInProbe` module, through
     * `AuthLiveApp.serve()`, with its tables installed. `mailer` is the
     * local mail server's, for a case that reads auth mail, or `null`
     * for a `log` mailer.
     */
    public static async serve(
        harness: LiveDatabaseHarness,
        applicationName: string,
        mailer: SmtpMailerConfig | null = null
    ): Promise<BootedAuthLiveApp>
    {
        return await AuthLiveApp.serve(harness, {
            applicationName: applicationName,
            mailer: mailer,
            extraOverrides: SignInProbeApp.OVERRIDES,
        });
    }

    /** Who `answer`, an answer of `/whoami`, says the request acted as. Fails loud for any other answer. */
    public static whoAmIOf(answer: SessionLiveAnswer): SignInProbeWhoAmI
    {
        const body: unknown = answer.status === 200 ? JSON.parse(answer.body) : null;

        if (typeof body !== "object" || body === null || "isAuthenticated" in body === false || "userId" in body === false)
        {
            throw new Error(`SignInProbeApp: a /whoami answer was expected, and this one is ${answer.status}: ${answer.body}`);
        }

        return body as SignInProbeWhoAmI;
    }

    /** Who the app takes `client`'s session to be. */
    public static async whoAmI(client: SignedInLiveClient): Promise<SignInProbeWhoAmI>
    {
        return SignInProbeApp.whoAmIOf(await client.send("GET", "/whoami"));
    }

    /** Who the app takes a request carrying `cookie` to be, as when someone replays a cookie they copied. */
    public static async whoCarries(application: Application, cookie: string | null): Promise<SignInProbeWhoAmI>
    {
        return SignInProbeApp.whoAmIOf(await SessionLiveApp.send(application, "GET", "/whoami", { cookie: cookie }));
    }
}
