import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join as joinPath } from "node:path";

import { InvalidCredentialsException } from "#voltis/modules/Auth/Exceptions/InvalidCredentialsException";
import { InvalidResetLinkException } from "#voltis/modules/Auth/Exceptions/InvalidResetLinkException";
import { AuthLiveApp } from "#voltis/modules/Testing/Internal/Auth/AuthLiveApp";
import type { ComposedAuthLiveApp, RecordedAuthEvent } from "#voltis/modules/Testing/Internal/Auth/AuthLiveApp";
import { AuthLiveStore } from "#voltis/modules/Testing/Internal/Auth/AuthLiveStore";
import type { ReadAuthMail } from "#voltis/modules/Testing/Internal/Auth/AuthMailReading";
import { ReceivedAuthMails } from "#voltis/modules/Testing/Internal/Auth/ReceivedAuthMails";
import { SignedInLiveClient } from "#voltis/modules/Testing/Internal/Auth/SignedInLiveClient";
import type { LiveAnsweredUser, SignedUpLiveUser } from "#voltis/modules/Testing/Internal/Auth/SignedInLiveClient";
import { LiveApp } from "#voltis/modules/Testing/Internal/Database/LiveApp";
import { liveDatabaseTestsEnabled } from "#voltis/modules/Testing/Internal/Database/LiveDatabaseGate";
import { LiveDatabaseHarness } from "#voltis/modules/Testing/Internal/Database/LiveDatabaseHarness";
import { FixtureComposer } from "#voltis/modules/Testing/Internal/Fixtures/FixtureComposer";
import { LocalSmtpServer } from "#voltis/modules/Testing/Internal/Mail/LocalSmtpServer";
import { SubprocessApp } from "#voltis/modules/Testing/Internal/Process/SubprocessApp";
import type { SubprocessRun } from "#voltis/modules/Testing/Internal/Process/SubprocessRun";
import { QueueLiveApp } from "#voltis/modules/Testing/Internal/Queue/QueueLiveApp";
import type { SessionLiveAnswer } from "#voltis/modules/Testing/Internal/Session/SessionLiveApp";

/**
 * The auth system run from a minified build, as a deploy runs it. The
 * auth live app, with the `BundleProbe` module's routes added, is built
 * once for the file with `voltis build --minify`, which renames every
 * class, and every case drives that bundle: its server, run as a process
 * of its own, over a real socket, and its commands, each run to its
 * exit. The default suite and the other live files run the source,
 * where every class keeps its name, so this file is where a lookup by a
 * class's name, a class bundled in two copies, or a registration that
 * lost its type name would show.
 *
 * It runs the main flows (sign-up, sign-in and its refusal, sign-out, a
 * password reset by its mailed link, a change of address by its mailed
 * code), `auth:install-tables` creating auth's tables and `auth:prune`
 * run from the bundle, and read-only mode while signed in as another
 * user, where the loader finds `AllowWhileImpersonatingMiddleware` on a
 * route by the class itself: a write on an unmarked route, and on a
 * route carrying a middleware of the app's own with the mark's readable
 * name, is refused, and one on a marked route runs. A controller of the
 * app's own that takes `AuthManager`, `PasswordManager`, `EmailVerifier`
 * and `MagicLinkManager` through its constructor is built with the
 * instances the facades front, which the bundle's container finds only
 * by the type names the Auth module registered them under, since the
 * build renames those classes. Every mail goes to a local mail server
 * on 127.0.0.1, and the bundle's server writes each auth event it hears
 * to the events file, with its own process id.
 *
 * The tables are installed once, by the bundle's own commands, and the
 * users and sessions emptied before each case. Runs only under the open
 * gate (`bun run test:auth:live`); under `test:all` every case skips and
 * the hooks return before any socket.
 */

const liveTest = test.skipIf(liveDatabaseTestsEnabled() === false);
const harness = new LiveDatabaseHarness({ fileTag: "auth_minified_build" });
const store = new AuthLiveStore(harness);

/** How long `voltis build --minify` may take, as the auth live app's own build case allows. */
const BUILD_TIMEOUT_MS = 120_000;

/** How long a command run from the bundle may take to exit. */
const COMMAND_EXIT_TIMEOUT_MS = 30_000;

/** How long the file's set-up may take: the build, the two commands that install the tables, and the bundle's server starting. */
const SET_UP_TIMEOUT_MS = BUILD_TIMEOUT_MS + 3 * COMMAND_EXIT_TIMEOUT_MS;

/** How long a case that runs a command from the bundle may take: the command at its bound, and the requests around it. */
const COMMAND_CASE_TIMEOUT_MS = COMMAND_EXIT_TIMEOUT_MS + 15_000;

/** How long a case waits for the local mail server to receive the mail the bundle's server sent. */
const MAIL_WAIT_MS = 10_000;

const PASSWORD = "correct horse battery";

const NEW_PASSWORD = "a new horse, battery included";

/**
 * The `BundleProbe` module's files, laid over the auth live app's own:
 * its write carrying a lookalike of the read-only mark, and its page
 * whose controller takes auth's services through its constructor.
 */
const BUNDLE_PROBE_FILES: readonly string[] = [
    "modules/BundleProbe/BundleProbeModule.ts",
    "modules/BundleProbe/Interface/Routes/bundle-probe.routes.ts",
    "modules/BundleProbe/Interface/Middleware/ReadOnlyMarkLookalikeMiddleware.ts",
    "modules/BundleProbe/Interface/Controllers/AuthServicesController.ts",
];

/** Auth's services an application takes through a constructor, by the type names it writes for them. */
const AUTH_SERVICE_TYPE_NAMES: readonly string[] = ["AuthManager", "PasswordManager", "EmailVerifier", "MagicLinkManager"];

/** The tables auth's install creates beside the users table, by their default names. */
const LINK_AND_CODE_TABLES: readonly string[] = ["reset_tokens", "magic_login_links", "email_verification_codes"];

/** The users table's columns the install creates from the fixture's declaration: the framework's, its timestamps and its soft-delete column. */
const INSTALLED_USERS_COLUMNS: readonly string[] = [
    "created_at",
    "deleted_at",
    "email",
    "email_verified_at",
    "id",
    "password_hash",
    "sessions_invalidated_stamp",
    "updated_at",
];

/** The built app and the mail server its auth mail goes to, made once for the file. */
type BuiltApp = {
    readonly app: ComposedAuthLiveApp;
    readonly mailServer: LocalSmtpServer;
};

let builtApp: BuiltApp | null = null;

let bundleServer: SubprocessApp | null = null;

/** The app built for the file, with its mail server. */
function built(): BuiltApp
{
    if (builtApp === null)
    {
        throw new Error("The auth live app was not built with voltis build --minify.");
    }

    return builtApp;
}

/** The bundle's server, run as a process of its own. */
function server(): SubprocessApp
{
    if (bundleServer === null)
    {
        throw new Error("The auth live app's bundle was not started as a server.");
    }

    return bundleServer;
}

/** A client of the bundle's server, holding no session yet. */
function clientOfTheBundle(): SignedInLiveClient
{
    return new SignedInLiveClient({ baseUrl: server().baseUrl });
}

/** Runs one command from the bundle, as `bun dist/main.compiled.js <arguments>` in the app's root, and waits for it to exit. */
async function runFromTheBundle(commandArguments: readonly string[]): Promise<SubprocessRun>
{
    return await SubprocessApp.runToExit(built().app.composedRoot, {
        entry: LiveApp.BUNDLE_ENTRY,
        arguments: commandArguments,
        exitTimeoutMs: COMMAND_EXIT_TIMEOUT_MS,
    });
}

/**
 * Installs the tables the app signs users in with, by the bundle's own
 * commands as a deploy installs them: the session's table, and auth's
 * users table and three tables of links and codes. The users table's two
 * columns of the app's own are added by `AuthLiveApp.addAppOwnUsersColumns()`.
 */
async function installTablesFromTheBundle(): Promise<void>
{
    (await runFromTheBundle(["session:install-table"])).expectExitCode(0);
    (await runFromTheBundle(["auth:install-tables"])).expectExitCode(0);
}

/** Signs a new user up through the bundle's server, signed in on the client handed back. */
async function signUp(email: string): Promise<SignedUpLiveUser>
{
    return await SignedInLiveClient.signedUp({ baseUrl: server().baseUrl }, email, PASSWORD);
}

/** The user `client`'s session is signed in as, read through `GET /me`, or `null` for a guest. */
async function signedInUserOf(client: SignedInLiveClient): Promise<LiveAnsweredUser | null>
{
    return (await client.whoAmI()).user;
}

/** The first auth email the local mail server received for `address`, waiting until one has arrived. */
async function mailReceivedBy(address: string): Promise<ReadAuthMail>
{
    return await ReceivedAuthMails.waitForNextSentTo(built().mailServer, address, { ceilingMs: MAIL_WAIT_MS });
}

/** Each auth event the bundle's server has written since the case began, as its name and whether the bundle's server heard it. */
function eventsHeardByTheBundle(): readonly (readonly [string, boolean])[]
{
    return AuthLiveApp.eventsIn(built().app.eventsFile).map((event: RecordedAuthEvent) => [event.name, event.pid === server().pid] as const);
}

/** The status of a JSON error answer, its `code`, and its errors by field, each `null` when the answer has none. */
function refusalOf(answer: SessionLiveAnswer): { readonly status: number; readonly code: unknown; readonly errors: unknown }
{
    const body = JSON.parse(answer.body) as { readonly code?: unknown; readonly errors?: unknown };

    return { status: answer.status, code: body.code ?? null, errors: body.errors ?? null };
}

/** The rows of `tableName` in the test file's schema, with the columns named. */
async function rowsOf(tableName: string, columns: string): Promise<readonly Readonly<Record<string, unknown>>[]>
{
    return (await harness.adminExecute(`select ${columns} from ${harness.qualifiedName(tableName)} order by created_at`)).rows;
}

/** Auth's four tables as `auth:install-tables` names them, each with the test file's schema, in the order it creates them. */
function qualifiedAuthTableNames(): string
{
    return ["users", ...LINK_AND_CODE_TABLES].map((tableName) => `${harness.schemaName}.${tableName}`).join(", ");
}

/**
 * An admin's client signed in as another user in read-only mode, through
 * the bundle's server: the target signs up, the admin signs up, and the
 * admin starts acting as the target.
 */
async function adminActingAsAnotherUserReadOnly(): Promise<{ readonly admin: SignedUpLiveUser; readonly target: SignedUpLiveUser }>
{
    const target = await signUp("target@example.test");
    const admin = await signUp("admin@example.test");
    const started = await admin.client.send("POST", "/impersonation/start", { json: { userId: target.userId, readOnly: true } });

    if (started.status !== 200)
    {
        throw new Error(`Signing in as another user was answered ${started.status}: ${started.body}`);
    }

    return { admin: admin, target: target };
}

beforeAll(async () =>
{
    if (liveDatabaseTestsEnabled() === false)
    {
        return;
    }

    await harness.start();

    // The mail server's port is written into the app's config, which the
    // build bundles, so the server is started first and kept for the file.
    const mailServer = await LocalSmtpServer.start();
    const app = await AuthLiveApp.compose(harness, {
        applicationName: "voltis-live-auth-minified-build",
        mailer: mailServer.mailerConfig(),
        extraOverrides: LiveApp.overridesAtTheirPaths(BUNDLE_PROBE_FILES, AuthLiveApp.OVERRIDES_BASE),
    });

    await LiveApp.buildMinified(app.composedRoot, BUILD_TIMEOUT_MS);

    builtApp = { app: app, mailServer: mailServer };

    await installTablesFromTheBundle();
    await AuthLiveApp.addAppOwnUsersColumns(harness);

    // The fixture's entry runs `serve`, which prints its startup box in
    // place of the server's own line, so the bundle is ready once the
    // server status file it writes on binding names it.
    bundleServer = await SubprocessApp.start(app.composedRoot, {
        entry: LiveApp.BUNDLE_ENTRY,
        readiness: { kind: "status-file" },
        env: QueueLiveApp.CONSOLE_LOGGING,
    });
}, SET_UP_TIMEOUT_MS);

beforeEach(async () =>
{
    if (liveDatabaseTestsEnabled() === false)
    {
        return;
    }

    // Emptying the users table empties the tables of links and codes,
    // which refer to it.
    await harness.adminExecuteRaw(`truncate ${harness.qualifiedName("users")}, ${harness.qualifiedName("sessions")} cascade`);
    await AuthLiveApp.addAppOwnUsersColumns(harness);
    await Bun.write(built().app.eventsFile, "");
});

afterAll(async () =>
{
    try
    {
        await SubprocessApp.terminateAll();
    }
    finally
    {
        await LocalSmtpServer.stopAll();
        await FixtureComposer.removeAll();
        await harness.stop();
    }
});

describe("signing up, in and out, through the bundle's server", () =>
{
    liveTest("sign-up creates the user with a hashed password and signs them in, and the bundle's own process dispatches UserCreatedEvent, then UserSignedInEvent, to the app's subscriber", async () =>
    {
        const user = await signUp("sign-up@example.test");
        const [storedUser] = await rowsOf("users", "id, email, password_hash");

        expect(await signedInUserOf(user.client)).toEqual({ id: user.userId, email: "sign-up@example.test" });
        expect(String(storedUser?.["id"])).toBe(user.userId);
        expect(storedUser?.["password_hash"]).toStartWith("$");
        expect(storedUser?.["password_hash"]).not.toContain(PASSWORD);
        expect(eventsHeardByTheBundle()).toEqual([["UserCreatedEvent", true], ["UserSignedInEvent", true]]);
    });

    liveTest("sign-in with the right password signs a new session in as the user, who the next request reads", async () =>
    {
        const user = await signUp("sign-in@example.test");
        const client = clientOfTheBundle();
        const answer = await client.send("POST", "/sign-in", { json: { email: "sign-in@example.test", password: PASSWORD } });

        expect([answer.status, JSON.parse(answer.body)]).toEqual([200, { id: user.userId }]);
        expect(await signedInUserOf(client)).toEqual({ id: user.userId, email: "sign-in@example.test" });
        expect(eventsHeardByTheBundle().at(-1)).toEqual(["UserSignedInEvent", true]);
    });

    liveTest("sign-in with a wrong password is answered as a failed check of the email field, its exception mapped by its class in the bundle, and signs nobody in", async () =>
    {
        await signUp("wrong-password@example.test");

        const client = clientOfTheBundle();
        const answer = await client.send("POST", "/sign-in", { json: { email: "wrong-password@example.test", password: "not the password" } });

        expect(refusalOf(answer)).toEqual({ status: 422, code: "validation_failed", errors: { email: [InvalidCredentialsException.MESSAGE] } });
        expect(await signedInUserOf(client)).toBeNull();
        expect(eventsHeardByTheBundle().at(-1)).toEqual(["SignInFailedEvent", true]);
    });

    liveTest("a guest's sign-out, on a route in the auth group, is refused with a 401 by the group's middleware the bundle resolved", async () =>
    {
        const guest = clientOfTheBundle();

        const signedOut = await guest.send("POST", "/sign-out");

        expect(refusalOf(signedOut)).toEqual({ status: 401, code: "unauthorised", errors: null });
        expect(eventsHeardByTheBundle()).toEqual([]);
    });

    liveTest("sign-out deletes the session's row, so the cookie it was signed in with reads as a guest's", async () =>
    {
        const user = await signUp("sign-out@example.test");
        const cookieBeforeSignOut = user.client.cookie;
        const sessionsBeforeSignOut = await store.sessionCountOf(user.userId);

        const signedOut = await user.client.send("POST", "/sign-out");
        const readWithTheOldCookie = await SignedInLiveClient.whoCarries({ baseUrl: server().baseUrl }, cookieBeforeSignOut);

        expect(signedOut.status).toBe(204);
        expect([sessionsBeforeSignOut, await store.sessionCountOf(user.userId)]).toEqual([1, 0]);
        expect(readWithTheOldCookie).toEqual(SignedInLiveClient.GUEST);
        expect(eventsHeardByTheBundle().at(-1)).toEqual(["UserSignedOutEvent", true]);
    });
});

describe("a password reset and a change of address, by the mail the bundle's server sends", () =>
{
    liveTest("a reset link mailed by the bundle sets the new password: the new one signs in, the old one no longer does, and the session signed in before the reset is ended", async () =>
    {
        const user = await signUp("reset@example.test");
        const asked = await clientOfTheBundle().send("POST", "/password/forgot", { json: { email: "reset@example.test" } });
        const resetMail = await mailReceivedBy("reset@example.test");
        const reset = await clientOfTheBundle().send("POST", "/password/reset", { json: { token: resetMail.token, password: NEW_PASSWORD } });

        expect([asked.status, resetMail.kind, reset.status]).toEqual([204, "password-reset", 204]);
        expect(await SignedInLiveClient.signsIn({ baseUrl: server().baseUrl }, "reset@example.test", NEW_PASSWORD)).toBe(true);
        expect(refusalOf(await SignedInLiveClient.attemptSignIn({ baseUrl: server().baseUrl }, { email: "reset@example.test", password: PASSWORD })).errors)
            .toEqual({ email: [InvalidCredentialsException.MESSAGE] });
        expect(await signedInUserOf(user.client)).toBeNull();
    });

    liveTest("a reset link's token sent a second time is answered as a failed check of the token field", async () =>
    {
        await signUp("reset-twice@example.test");
        await clientOfTheBundle().send("POST", "/password/forgot", { json: { email: "reset-twice@example.test" } });

        const { token } = await mailReceivedBy("reset-twice@example.test");
        const firstUse = await clientOfTheBundle().send("POST", "/password/reset", { json: { token: token, password: NEW_PASSWORD } });
        const secondUse = await clientOfTheBundle().send("POST", "/password/reset", { json: { token: token, password: "a third password" } });

        expect(firstUse.status).toBe(204);
        expect(refusalOf(secondUse)).toEqual({ status: 422, code: "validation_failed", errors: { token: [InvalidResetLinkException.MESSAGE] } });
    });

    liveTest("a change of address confirmed with the code mailed to the new address moves the account there, verified, and the session goes on as the user at the new address", async () =>
    {
        const user = await signUp("old-address@example.test");
        const requested = await user.client.send("POST", "/email/change", { json: { email: "new-address@example.test", currentPassword: PASSWORD } });
        const codeMail = await mailReceivedBy("new-address@example.test");
        const confirmed = await user.client.send("POST", "/email/change/confirm", { json: { code: codeMail.code } });
        const [storedUser] = await rowsOf("users", "email, email_verified_at");

        expect([requested.status, codeMail.kind]).toEqual([200, "email-change-code"]);
        expect([confirmed.status, JSON.parse(confirmed.body)]).toEqual([200, { id: user.userId, email: "new-address@example.test" }]);
        expect(await signedInUserOf(user.client)).toEqual({ id: user.userId, email: "new-address@example.test" });
        expect(storedUser?.["email"]).toBe("new-address@example.test");
        expect(storedUser?.["email_verified_at"]).not.toBeNull();
        expect(eventsHeardByTheBundle().slice(-2)).toEqual([["EmailChangeRequestedEvent", true], ["EmailChangedEvent", true]]);
    });
});

describe("read-only mode while signed in as another user, judged by the mark's class in the bundle", () =>
{
    liveTest("the bundle renames the mark's class and the lookalike's, so neither is declared under its own name and the mark's name survives only as text", () =>
    {
        const bundleSource = readFileSync(joinPath(built().app.composedRoot, LiveApp.BUNDLE_ENTRY), "utf-8");

        expect(bundleSource).not.toMatch(/class AllowWhileImpersonatingMiddleware\b/u);
        expect(bundleSource).not.toMatch(/class ReadOnlyMarkLookalikeMiddleware\b/u);
        expect(bundleSource).toContain('"AllowWhileImpersonatingMiddleware"');
    });

    liveTest("a write on a route with no mark is refused with a 403 whose code is impersonation_read_only", async () =>
    {
        const { admin } = await adminActingAsAnotherUserReadOnly();

        const write = await admin.client.send("POST", "/writes/unmarked");

        expect(refusalOf(write)).toEqual({ status: 403, code: "impersonation_read_only", errors: null });
    });

    liveTest("a write on a route carrying AllowWhileImpersonatingMiddleware runs, as the other user, with the admin as the impersonator", async () =>
    {
        const { admin, target } = await adminActingAsAnotherUserReadOnly();

        const write = await admin.client.send("POST", "/writes/marked");

        expect([write.status, JSON.parse(write.body)]).toEqual([200, {
            user: { id: target.userId, email: "target@example.test" },
            impersonator: { id: admin.userId, email: "admin@example.test" },
            isAuthenticated: true,
            isImpersonating: true,
        }]);
    });

    liveTest("a write on a route carrying a middleware of the app's own whose readable name is the mark's is refused like an unmarked one, so the mark is found by its class and never by a name", async () =>
    {
        const { admin } = await adminActingAsAnotherUserReadOnly();

        const write = await admin.client.send("POST", "/writes/lookalike");

        expect(refusalOf(write)).toEqual({ status: 403, code: "impersonation_read_only", errors: null });
    });
});

describe("auth's services, taken through the constructor of a controller of the app's own", () =>
{
    liveTest("the bundle renames AuthManager, PasswordManager, EmailVerifier and MagicLinkManager, so none is declared under the name an application writes for it", () =>
    {
        const bundleSource = readFileSync(joinPath(built().app.composedRoot, LiveApp.BUNDLE_ENTRY), "utf-8");

        expect(AUTH_SERVICE_TYPE_NAMES.filter((typeName) => new RegExp(`class ${typeName}\\b`, "u").test(bundleSource))).toEqual([]);
    });

    liveTest("the bundle's server builds the controller with the instances the facades front, since each service is registered under the type name its parameter is written with, never its class's minified name", async () =>
    {
        const answer = await clientOfTheBundle().send("GET", "/auth-services");

        expect([answer.status, JSON.parse(answer.body)]).toEqual([200, {
            AuthManager: true,
            PasswordManager: true,
            EmailVerifier: true,
            MagicLinkManager: true,
        }]);
    });
});

describe("auth's commands run from the bundle", () =>
{
    liveTest("auth:install-tables creates the users table with the framework's columns from the declaration the bundle carries, and the three tables of links and codes, and names the app's own columns it leaves to the app", async () =>
    {
        await harness.adminExecuteRaw(`drop table ${[...LINK_AND_CODE_TABLES, "users"].map((tableName) => harness.qualifiedName(tableName)).join(", ")}`);

        const install = await runFromTheBundle(["auth:install-tables"]);

        install.expectExitCode(0);
        expect(await harness.tablesInOwnSchema()).toEqual(expect.arrayContaining(["users", ...LINK_AND_CODE_TABLES]));
        expect((await harness.columnsOf("users")).map((column) => column.name).toSorted()).toEqual([...INSTALLED_USERS_COLUMNS]);
        expect(install.standardOutput).toContain(`Created: ${qualifiedAuthTableNames()}.`);
        expect(install.standardOutput).toContain("first_name, last_name");
    }, COMMAND_CASE_TIMEOUT_MS);

    liveTest("auth:prune deletes an expired reset link and a change of address left unconfirmed past its limit, keeps a link that has not expired, and says what it deleted", async () =>
    {
        await signUp("expired-link@example.test");
        await signUp("live-link@example.test");

        const changing = await signUp("unconfirmed@example.test");

        await clientOfTheBundle().send("POST", "/password/forgot", { json: { email: "expired-link@example.test" } });
        await clientOfTheBundle().send("POST", "/password/forgot", { json: { email: "live-link@example.test" } });
        await changing.client.send("POST", "/email/change", { json: { email: "unconfirmed-new@example.test", currentPassword: PASSWORD } });

        // Aged by the rows' own times, which the prune judges by the
        // database's clock.
        await harness.adminExecuteRaw(
            `update ${harness.qualifiedName("reset_tokens")} set expires_at = now() - interval '1 second' where email = 'expired-link@example.test'`
        );
        await harness.adminExecuteRaw(`update ${harness.qualifiedName("email_verification_codes")} set created_at = now() - interval '3 days'`);

        const prune = await runFromTheBundle(["auth:prune"]);

        prune.expectExitCode(0);
        expect(prune.standardOutput).toContain("Deleted 1 expired link(s), and 1 expired code(s) and unconfirmed change(s) of address.");
        expect((await rowsOf("reset_tokens", "email")).map((row) => row["email"])).toEqual(["live-link@example.test"]);
        expect(await rowsOf("email_verification_codes", "id")).toEqual([]);
    }, COMMAND_CASE_TIMEOUT_MS);
});
