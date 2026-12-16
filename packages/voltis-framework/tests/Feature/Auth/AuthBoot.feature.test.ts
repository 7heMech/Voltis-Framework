import { describe, expect, test } from "bun:test";
import { AuthNotConfiguredError } from "#voltis/modules/Auth/Errors/AuthNotConfiguredError";
import { FailureCapture } from "#voltis/modules/Testing/Internal/Assertions/FailureCapture";
import { ProcessStreamCapture } from "#voltis/modules/Testing/Internal/Console/ProcessStreamCapture";
import type { FixtureOverrides } from "#voltis/modules/Testing/Internal/Fixtures/FixtureComposer";
import { FeatureApp } from "../Support/FeatureApp";
import { FeatureFixtureComposer } from "../Support/FeatureFixtureComposer";
import { FeatureTestHarness } from "../Support/FeatureTestHarness";

/**
 * When an app names its users table, through a real `Application.boot()`
 * and `run()`: `Auth.configure()` belongs in the `boot()` of the module
 * that declares the table, so the table is fixed before the first
 * request or command, and a route that loads the signed-in user can
 * never run in an app that named none.
 *
 * The file pins the two halves of that over the assembled framework. An
 * app with such a route and nothing configured does not start its
 * server, while an app that uses no auth does. And once every module has
 * booted, the call is refused wherever app code makes it: from a
 * request's handler, from a command, and from a timer armed at boot that
 * runs outside every scope. A first call is too late, and takes no
 * table; a second, in an app that configured auth at boot, is refused as
 * a second call. The apps are `minimal-app` with modules of the
 * `auth-web-group` fixture, and have no database.
 */

/** The `Accounts` module: the web group with the loader, the auth group, and routes in them. It configures nothing. */
const ACCOUNTS_MODULE_FILES: readonly string[] = [
    "modules/Accounts/AccountsModule.ts",
    "modules/Accounts/Application/Services/HandlerRuns.ts",
    "modules/Accounts/Interface/Routes/accounts.routes.ts",
];

/** The `LateConfigure` module: a route, a command and a timer armed at boot, each calling `Auth.configure()`. */
const LATE_CONFIGURE_MODULE_FILES: readonly string[] = [
    "modules/LateConfigure/LateConfigureModule.ts",
    "modules/LateConfigure/Application/Services/ConfigureAttempt.ts",
    "modules/LateConfigure/Application/Services/TimerConfigureCall.ts",
    "modules/LateConfigure/Interface/Commands/LateConfigureCommand.ts",
    "modules/LateConfigure/Interface/Routes/late-configure.routes.ts",
];

/** The `Users` module, which calls `Auth.configure()` in its `boot()`. */
const USERS_MODULE_FILES: readonly string[] = [
    "modules/Users/UsersModule.ts",
    "modules/Users/Infrastructure/Persistence/Schema/UsersTable.ts",
];

/** How one call to `Auth.configure()` ended, and whether it ran inside a scope, as the `LateConfigure` module reports it. */
type ConfigureReport =
    | {
        readonly outcome: "accepted";
        readonly ranInsideAScope: boolean;
    }
    | {
        readonly outcome: "refused";
        readonly refusal: string;
        readonly code: string | null;
        readonly ranInsideAScope: boolean;
    };

/** How a lookup of a user through `Auth` ended, as the `LateConfigure` module reports it. */
type UserLookupReport =
    | { readonly outcome: "answered" }
    | { readonly outcome: "refused"; readonly refusal: string };

/**
 * One place app code runs once every module has booted: how the app is
 * started for it, how to have it call `Auth.configure()` there, and
 * whether that code runs inside a request's, a command's or a job's
 * scope.
 */
type CallSite = {
    readonly label: string;
    readonly startApp: (applicationRoot: string) => Promise<FeatureApp>;
    readonly callConfigure: (app: FeatureApp) => Promise<ConfigureReport>;
    readonly runsInsideAScope: boolean;
};

/** Composes `minimal-app` with the given modules of the `auth-web-group` fixture, and returns its root. */
async function composeWithModules(...moduleFiles: readonly (readonly string[])[]): Promise<string>
{
    const overrides: FixtureOverrides = FeatureFixtureComposer.overridesAtTheirPaths("auth-web-group", moduleFiles.flat());

    return await FeatureFixtureComposer.compose("minimal-app", overrides);
}

/** Has a route's handler call `Auth.configure()`, and reads how the call ended from its answer. */
async function callConfigureFromARequest(app: FeatureApp): Promise<ConfigureReport>
{
    const answered = await app.fetch("/late-configure/from-a-request");

    return (await answered.json()) as ConfigureReport;
}

/** Runs the command that calls `Auth.configure()`, and reads the one JSON line it prints. */
async function callConfigureFromACommand(app: FeatureApp): Promise<ConfigureReport>
{
    const captured = await ProcessStreamCapture.during(() => app.app.handleCommand(["late-configure:call"]));
    const reportLine = captured.stdout.split("\n").find((line) => line.trimStart().startsWith("{"));

    expect(captured.result).toBe(0);
    expect(reportLine).toBeDefined();

    return JSON.parse(reportLine ?? "null") as ConfigureReport;
}

/** Releases the call the timer armed at boot makes, and reads how it ended from the releasing request's answer. */
async function callConfigureFromATimer(app: FeatureApp): Promise<ConfigureReport>
{
    const answered = await app.fetch("/late-configure/from-a-timer");

    return (await answered.json()) as ConfigureReport;
}

/** How a lookup of a user through `Auth` ended in the app, which shows whether a users table was taken. */
async function lookUpAUserIn(app: FeatureApp): Promise<UserLookupReport>
{
    const answered = await app.fetch("/late-configure/user-lookup");

    return (await answered.json()) as UserLookupReport;
}

/** Serves the app, for a call made from a request or from a timer that a request releases. */
async function serveApp(applicationRoot: string): Promise<FeatureApp>
{
    return await FeatureApp.serve(applicationRoot);
}

/** Boots the app with no server, as for a command: the refusal must not wait for a server to start. */
async function bootAppWithNoServer(applicationRoot: string): Promise<FeatureApp>
{
    return await FeatureApp.boot(applicationRoot);
}

const CALL_SITES: readonly CallSite[] = [
    {
        label: "a request's handler",
        startApp: serveApp,
        callConfigure: callConfigureFromARequest,
        runsInsideAScope: true,
    },
    {
        label: "a command, in an app booted with no server",
        startApp: bootAppWithNoServer,
        callConfigure: callConfigureFromACommand,
        runsInsideAScope: true,
    },
    {
        label: "a timer armed at boot, outside every scope",
        startApp: serveApp,
        callConfigure: callConfigureFromATimer,
        runsInsideAScope: false,
    },
];

describe("when an app names its users table (feature)", () =>
{
    FeatureTestHarness.installIsolation();

    describe("as the server starts", () =>
    {
        test("an app with a route that loads the signed-in user and nothing configured does not start: run() names the call to add, and nothing listens", async () =>
        {
            const app = await FeatureApp.boot(await composeWithModules(ACCOUNTS_MODULE_FILES));

            const refusal = await FailureCapture.rejection(async () => app.app.run(), AuthNotConfiguredError);

            expect(refusal.usedBy).toBe("A route that runs LoadAuthenticatedUserMiddleware");
            expect(refusal.message).toContain("Call Auth.configure({ users }) once, in the boot() of the module that declares the users table.");
            expect(() => app.app.serverUrl).toThrow("Cannot read the server URL before the application has booted and run.");
        });

        test("an app that uses no auth, with nothing configured and no route that loads the user, starts and answers", async () =>
        {
            const app = await FeatureApp.serve("minimal-app");

            const answered = await app.fetch("/hello");

            expect(answered.status).toBe(200);
        });
    });

    describe("Auth.configure() once every module has booted", () =>
    {
        test.each([...CALL_SITES])("in an app that configured nothing, a first call from $label is refused as too late", async ({ startApp, callConfigure, runsInsideAScope }) =>
        {
            const app = await startApp(await composeWithModules(LATE_CONFIGURE_MODULE_FILES));

            const report = await callConfigure(app);

            expect(report).toEqual({
                outcome: "refused",
                refusal: "AuthConfiguredTooLateError",
                code: "auth-configured-too-late",
                ranInsideAScope: runsInsideAScope,
            });
        });

        test("a first call refused as too late takes no users table: a later lookup is still refused as nothing configured", async () =>
        {
            const app = await FeatureApp.serve(await composeWithModules(LATE_CONFIGURE_MODULE_FILES));

            await callConfigureFromARequest(app);

            expect(await lookUpAUserIn(app)).toEqual({ outcome: "refused", refusal: "AuthNotConfiguredError" });
        });

        test.each([...CALL_SITES])("in an app that configured auth at boot, a second call from $label is refused as a second call", async ({ startApp, callConfigure, runsInsideAScope }) =>
        {
            const app = await startApp(await composeWithModules(LATE_CONFIGURE_MODULE_FILES, USERS_MODULE_FILES));

            const report = await callConfigure(app);

            expect(report).toEqual({
                outcome: "refused",
                refusal: "AuthAlreadyConfiguredError",
                code: "auth-already-configured",
                ranInsideAScope: runsInsideAScope,
            });
        });
    });
});
