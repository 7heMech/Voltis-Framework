import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { join as joinPath } from "node:path";

import { AuthLiveApp } from "@voltis/modules/Testing/Internal/Auth/AuthLiveApp";
import { AuthMailReading } from "@voltis/modules/Testing/Internal/Auth/AuthMailReading";
import { SignedInLiveClient } from "@voltis/modules/Testing/Internal/Auth/SignedInLiveClient";
import { LiveApp } from "@voltis/modules/Testing/Internal/Database/LiveApp";
import { LiveDatabaseHarness } from "@voltis/modules/Testing/Internal/Database/LiveDatabaseHarness";
import { liveDatabaseTestsEnabled } from "@voltis/modules/Testing/Internal/Database/LiveDatabaseGate";
import { LocalSmtpServer } from "@voltis/modules/Testing/Internal/Mail/LocalSmtpServer";
import { SubprocessApp } from "@voltis/modules/Testing/Internal/Process/SubprocessApp";
import { QueueLiveApp } from "@voltis/modules/Testing/Internal/Queue/QueueLiveApp";

/**
 * The auth live fixture end to end, as every auth live suite uses it:
 * composed over the harness's database, booted with the session's, the
 * queue's and auth's tables installed, served over a real socket, a user
 * signed up, signed out and signed in again through the routes in the
 * shape of the shipped kit's, an auth email queued and sent by a real
 * `queue:work` process to a local mail server and read back, every auth
 * event written to the events file, and the app built with
 * `voltis build --minify`. If a link fails here, no auth live suite can
 * run.
 *
 * Runs only under the open gate (`bun run test:auth:live`); under
 * `test:all` every case skips and the hooks return before any socket.
 */

const liveTest = test.skipIf(liveDatabaseTestsEnabled() === false);
const harness = new LiveDatabaseHarness({ fileTag: "auth_live_app" });

/** How long the minified build may take, as the mail tier's own build case allows. */
const BUILD_TIMEOUT_MS = 120_000;

/** The tables the file's schema holds, by name. */
async function tablesInTheFileSchema(): Promise<readonly string[]>
{
    const result = await harness.adminExecute(
        "select table_name from information_schema.tables where table_schema = $1 order by table_name",
        [harness.schemaName]
    );

    return result.rows.map((row) => String(row["table_name"]));
}

beforeAll(async () =>
{
    if (liveDatabaseTestsEnabled() === false)
    {
        return;
    }

    await harness.start();
});

beforeEach(async () =>
{
    if (liveDatabaseTestsEnabled() === false)
    {
        return;
    }

    await harness.resetFileSchemas();
});

afterAll(async () =>
{
    await harness.stop();
});

describe("AuthLiveApp", () =>
{
    // Registered first, so a worker serving from a composed root is killed
    // before LiveApp's teardown removes the root.
    SubprocessApp.installTeardown();
    LiveApp.installTeardown();
    LocalSmtpServer.installTeardown();

    liveTest("boot() installs the session's, the queue's and auth's tables in the file's schema", async () =>
    {
        expect(await tablesInTheFileSchema()).toEqual([]);

        await AuthLiveApp.boot(harness, { applicationName: "voltis-live-auth-app-tables", mailer: null });

        expect(await tablesInTheFileSchema()).toEqual(expect.arrayContaining([
            "email_verification_codes",
            "jobs",
            "magic_login_links",
            "reset_tokens",
            "sessions",
            "users",
        ]));
    });

    liveTest("over a socket, a user signs up, signs out and signs in again, and each auth event is written to the events file", async () =>
    {
        const { app, application } = await AuthLiveApp.serve(harness, { applicationName: "voltis-live-auth-app-sign-in", mailer: null });
        const client = new SignedInLiveClient(application);

        const signedUp = await client.send("POST", "/sign-up", { json: { email: "ada@example.test", password: "correct horse battery", firstName: "Ada" } });
        const signedOut = await client.send("POST", "/sign-out");

        // Signing out ends the session, and its CSRF token with it, so the
        // client forgets the token, as the starter kit's client does.
        client.forgetCsrfToken();

        const guest = await client.send("GET", "/me");
        const signedIn = await client.send("POST", "/sign-in", { json: { email: "ada@example.test", password: "correct horse battery" } });
        const me = await client.send("GET", "/me");

        expect([signedUp.status, signedOut.status, guest.status, signedIn.status]).toEqual([201, 204, 200, 200]);
        expect(JSON.parse(guest.body)).toEqual({ user: null });
        expect(JSON.parse(me.body)).toEqual({ user: { id: JSON.parse(signedUp.body).id, email: "ada@example.test" } });
        expect(AuthLiveApp.eventsIn(app.eventsFile).map((event) => event.name)).toEqual([
            "UserCreatedEvent",
            "UserSignedInEvent",
            "UserSignedOutEvent",
            "UserSignedInEvent",
        ]);
    });

    liveTest("an auth email queued in-process is sent by a spawned worker to the local mail server, and its link reads back", async () =>
    {
        const server = await LocalSmtpServer.start();
        const { app, application } = await AuthLiveApp.serve(harness, {
            applicationName: "voltis-live-auth-app-queued-mail",
            mailer: server.mailerConfig(),
            queuesMail: true,
        });
        const client = new SignedInLiveClient(application);

        await client.send("POST", "/sign-up", { json: { email: "ada@example.test", password: "correct horse battery", firstName: "Ada" } });
        const asked = await client.send("POST", "/password/forgot", { json: { email: "ada@example.test" } });

        expect(asked.status).toBe(204);
        expect(server.mails).toEqual([]);

        const worker = await QueueLiveApp.startWorker(app.composedRoot, ["--max-jobs=1"]);

        expect(await worker.waitForExit()).toEqual({ exitCode: 0, signalCode: null });

        const [received] = await server.waitForMails(1);

        if (received === undefined)
        {
            throw new Error("The local mail server's wait resolved with no mail.");
        }

        const resetMail = AuthMailReading.ofReceived(received);
        const events = await AuthLiveApp.waitForEvents(app.eventsFile, 3);

        expect([resetMail.to, resetMail.kind]).toEqual(["ada@example.test", "password-reset"]);
        expect(resetMail.token).toHaveLength(43);
        // The reset was asked for in this process, and its event dispatched
        // by the worker once the mail was handed over.
        expect(events.map((event) => [event.name, event.pid === worker.pid])).toEqual([
            ["UserCreatedEvent", false],
            ["UserSignedInEvent", false],
            ["PasswordResetRequestedEvent", true],
        ]);
    });

    liveTest("a client given the server's address drives it as one given the app does, so a case can drive a process of its own", async () =>
    {
        const { application } = await AuthLiveApp.serve(harness, { applicationName: "voltis-live-auth-app-address", mailer: null });
        const client = new SignedInLiveClient({ baseUrl: application.serverUrl });

        const signedUp = await client.send("POST", "/sign-up", { json: { email: "ada@example.test", password: "correct horse battery", firstName: "Ada" } });
        const me = await client.send("GET", "/me");

        expect(signedUp.status).toBe(201);
        expect(client.cookie).not.toBeNull();
        expect(JSON.parse(me.body).user.email).toBe("ada@example.test");
    });

    liveTest("the app builds with voltis build --minify and leaves a bundle", async () =>
    {
        const app = await AuthLiveApp.compose(harness, { applicationName: "voltis-live-auth-app-build", mailer: null });

        await LiveApp.buildMinified(app.composedRoot, BUILD_TIMEOUT_MS);

        expect(existsSync(joinPath(app.composedRoot, LiveApp.BUNDLE_ENTRY))).toBe(true);
    }, BUILD_TIMEOUT_MS + 10_000);
});
