import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";

import { Auth } from "@voltis/modules/Auth/Auth";
import { AuthLiveApp } from "@voltis/modules/Testing/Internal/Auth/AuthLiveApp";
import { AuthLiveStore, AuthLiveTable } from "@voltis/modules/Testing/Internal/Auth/AuthLiveStore";
import { AuthMailReading } from "@voltis/modules/Testing/Internal/Auth/AuthMailReading";
import { SignedInLiveClient } from "@voltis/modules/Testing/Internal/Auth/SignedInLiveClient";
import { TestUsersTable } from "@voltis/modules/Testing/Internal/Auth/TestUsersTable";
import { LiveApp } from "@voltis/modules/Testing/Internal/Database/LiveApp";
import { LiveDatabaseHarness } from "@voltis/modules/Testing/Internal/Database/LiveDatabaseHarness";
import { liveDatabaseTestsEnabled } from "@voltis/modules/Testing/Internal/Database/LiveDatabaseGate";
import { LocalSmtpServer } from "@voltis/modules/Testing/Internal/Mail/LocalSmtpServer";
import { SubprocessApp } from "@voltis/modules/Testing/Internal/Process/SubprocessApp";
import { QueueLiveApp } from "@voltis/modules/Testing/Internal/Queue/QueueLiveApp";

/**
 * The auth live fixture end to end, as every auth live suite uses it:
 * composed over the harness's database, booted with the session's, the
 * queue's and auth's tables installed and the fixture's own columns
 * added to the users table, served over a real socket, a user
 * signed up, signed out and signed in again through the routes in the
 * shape of the shipped kit's, every auth event written to the events
 * file, a user made and found through the `Auth` facade of the app
 * booted in this process, an auth email queued in this process and
 * sent by a real `queue:work` process to a local mail server, and the
 * app served with a local mail server of the case's own, which the
 * live files of links, codes and the change of address start from. If
 * a link fails here, no auth live suite can run. The minified build of the
 * fixture is built and run by `AuthMinifiedBuildLive.test.ts`, and what
 * a queued auth email's job holds by `AuthMailWorkersLive.test.ts`.
 *
 * Runs only under the open gate (`bun run test:auth:live`); under
 * `test:all` every case skips and the hooks return before any socket.
 */

const liveTest = test.skipIf(liveDatabaseTestsEnabled() === false);
const harness = new LiveDatabaseHarness({ fileTag: "auth_live_app" });

/** The users table's columns in the test file's schema, each as a create table would declare it, in the table's order. */
async function usersColumns(): Promise<readonly string[]>
{
    return (await harness.columnsOf("users")).map((column) => column.declaration);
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

    await harness.resetOwnSchemas();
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

    liveTest("boot() installs the session's, the queue's and auth's tables in the test file's schema", async () =>
    {
        expect(await harness.tablesInOwnSchema()).toEqual([]);

        await AuthLiveApp.boot(harness, { applicationName: "voltis-live-auth-app-tables", mailer: null });

        expect(await harness.tablesInOwnSchema()).toEqual(expect.arrayContaining([
            "email_verification_codes",
            "jobs",
            "magic_login_links",
            "reset_tokens",
            "sessions",
            "users",
        ]));
    });

    liveTest("addAppOwnUsersColumns() adds the fixture's own two columns to the users table auth:install-tables created, and changes nothing when run again", async () =>
    {
        const app = await AuthLiveApp.compose(harness, { applicationName: "voltis-live-auth-app-own-columns", mailer: null });

        await LiveApp.boot(app.composedRoot);
        await (await Auth.current().tableInstaller()).install();

        const frameworkColumns = await usersColumns();

        await AuthLiveApp.addAppOwnUsersColumns(harness);

        const withOwnColumns = await usersColumns();

        await AuthLiveApp.addAppOwnUsersColumns(harness);

        expect(frameworkColumns.some((column) => column.startsWith("first_name") || column.startsWith("last_name"))).toBe(false);
        expect(withOwnColumns).toEqual([...frameworkColumns, "first_name text not null", "last_name text"]);
        expect(await usersColumns()).toEqual(withOwnColumns);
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
        expect(SignedInLiveClient.whoAmIOf(guest)).toEqual(SignedInLiveClient.GUEST);
        expect(SignedInLiveClient.whoAmIOf(me)).toEqual({
            user: { id: JSON.parse(signedUp.body).id, email: "ada@example.test" },
            impersonator: null,
            isAuthenticated: true,
            isImpersonating: false,
        });
        expect(AuthLiveApp.eventsIn(app.eventsFile).map((event) => event.name)).toEqual([
            "UserCreatedEvent",
            "UserSignedInEvent",
            "UserSignedOutEvent",
            "UserSignedInEvent",
        ]);
    });

    liveTest("an auth email the app in this process queues waits as a job until a spawned worker sends it, to the local mail server", async () =>
    {
        const server = await LocalSmtpServer.start();
        const { app, application } = await AuthLiveApp.serve(harness, {
            applicationName: "voltis-live-auth-app-queued-mail",
            mailer: server.mailerConfig(),
            queuesMail: true,
        });

        await SignedInLiveClient.signedUp(application, "ada@example.test", "correct horse battery");

        const asked = await new SignedInLiveClient(application).send("POST", "/password/forgot", { json: { email: "ada@example.test" } });
        const queuedJobs = await QueueLiveApp.applicationRowsOf(harness, "jobs", { columns: ["job"], orderBy: "id" });

        expect(asked.status).toBe(204);
        expect(queuedJobs).toHaveLength(1);
        expect(server.mails).toEqual([]);

        const worker = await QueueLiveApp.startWorker(app.composedRoot, QueueLiveApp.ONE_JOB_THEN_EXIT);

        expect(await worker.waitForExit()).toEqual({ exitCode: 0, signalCode: null });
        expect(server.mails.map((received) => [received.envelopeRecipients, AuthMailReading.ofReceived(received).kind]))
            .toEqual([[["ada@example.test"], "password-reset"]]);
    });

    liveTest("serveWithLocalMailServer() serves the app with its auth mail sent, inside the request, to a mail server of the case's own, and hands back the app's name and the store over its tables", async () =>
    {
        const served = await AuthLiveApp.serveWithLocalMailServer(harness, "voltis-live-auth-app-mail-server");
        const { userId } = await SignedInLiveClient.signedUp(served.application, "ada@example.test", "correct horse battery");

        const asked = await new SignedInLiveClient(served.application).send("POST", "/password/forgot", { json: { email: "ada@example.test" } });

        expect(asked.status).toBe(204);
        expect(served.mailServer.mails.map((received) => [received.envelopeRecipients, AuthMailReading.ofReceived(received).kind]))
            .toEqual([[["ada@example.test"], "password-reset"]]);
        expect(await served.store.rowsOfUser(AuthLiveTable.ResetTokens, userId)).toHaveLength(1);
        expect(served.applicationName).toBe("voltis-live-auth-app-mail-server");
    });

    liveTest("serveWithLocalMailServer() with queuesMail queues the auth mail as a job, and sends the case's mail server nothing until a worker runs it", async () =>
    {
        const served = await AuthLiveApp.serveWithLocalMailServer(harness, "voltis-live-auth-app-mail-server-queued", { queuesMail: true });

        await SignedInLiveClient.signedUp(served.application, "ada@example.test", "correct horse battery");

        const asked = await new SignedInLiveClient(served.application).send("POST", "/password/forgot", { json: { email: "ada@example.test" } });

        expect(asked.status).toBe(204);
        expect(await QueueLiveApp.applicationRowsOf(harness, "jobs", { columns: ["job"], orderBy: "id" })).toHaveLength(1);
        expect(served.mailServer.mails).toEqual([]);
    });

    liveTest("createUser() makes a user through the Auth facade of the app booted in this process, with the password and verified address asked for, and userWithAddress() finds them", async () =>
    {
        await AuthLiveApp.boot(harness, { applicationName: "voltis-live-auth-app-create-user", mailer: null });

        const store = new AuthLiveStore(harness);
        const adaId = await AuthLiveApp.createUser({ email: "ada@example.test", password: "correct horse battery", emailVerified: true });
        const graceId = await AuthLiveApp.createUser({ email: "grace@example.test", password: null, firstName: "Grace" });
        const [adaRow] = await store.rowsOfUser(AuthLiveTable.Users, adaId);
        const [graceRow] = await store.rowsOfUser(AuthLiveTable.Users, graceId);

        // The id as the app hands it back: the fixture's bigint key reads as a number.
        expect([typeof adaId, typeof graceId]).toEqual(["number", "number"]);
        expect([adaRow?.["first_name"], adaRow?.["email_verified_at"] !== null, typeof adaRow?.["password_hash"]]).toEqual(["Ada", true, "string"]);
        expect([graceRow?.["first_name"], graceRow?.["email_verified_at"], graceRow?.["password_hash"]]).toEqual(["Grace", null, null]);
        expect(String(TestUsersTable.rowOf(await AuthLiveApp.userWithAddress("grace@example.test")).id)).toBe(String(graceId));
        await expect(AuthLiveApp.userWithAddress("nobody@example.test")).rejects.toThrow("AuthLiveApp: no user has the address nobody@example.test.");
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
});
