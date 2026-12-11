import { describe, expect, test } from "bun:test";

import { AuthMailKind } from "#voltis/modules/Auth/Enums/AuthMailKind";
import { AuthConfigInvalidError } from "#voltis/modules/Auth/Errors/AuthConfigInvalidError";
import { AuthMailNotConfiguredError } from "#voltis/modules/Auth/Errors/AuthMailNotConfiguredError";
import { EmailChangeCodeMail } from "#voltis/modules/Auth/Mail/EmailChangeCodeMail";
import { EmailChangeNoticeMail } from "#voltis/modules/Auth/Mail/EmailChangeNoticeMail";
import { EmailVerificationMail } from "#voltis/modules/Auth/Mail/EmailVerificationMail";
import { FirstPasswordMail } from "#voltis/modules/Auth/Mail/FirstPasswordMail";
import { MagicLinkMail } from "#voltis/modules/Auth/Mail/MagicLinkMail";
import { PasswordResetMail } from "#voltis/modules/Auth/Mail/PasswordResetMail";
import type { AuthMailClasses } from "#voltis/modules/Auth/Types/AuthMailClasses";
import type { HttpResponse } from "#voltis/modules/Http/HttpResponse";
import type { RouteContext } from "#voltis/modules/Http/Routing/Types/RouteHandler";
import { InvalidMailClassReason } from "#voltis/modules/Mail/Enums/InvalidMailClassReason";
import { InvalidMailClassError } from "#voltis/modules/Mail/Errors/InvalidMailClassError";
import { AccountsEmailChangeCodeMail } from "#voltis/modules/Auth/tests/fixtures/auth-app/modules/Accounts/Application/Mail/AccountsEmailChangeCodeMail";
import { AccountsEmailVerificationMail } from "#voltis/modules/Auth/tests/fixtures/auth-app/modules/Accounts/Application/Mail/AccountsEmailVerificationMail";
import { AccountsMagicLinkMail } from "#voltis/modules/Auth/tests/fixtures/auth-app/modules/Accounts/Application/Mail/AccountsMagicLinkMail";
import { AccountsPasswordResetMail } from "#voltis/modules/Auth/tests/fixtures/auth-app/modules/Accounts/Application/Mail/AccountsPasswordResetMail";
import { ConfigCasesTwinResetMail } from "#voltis/modules/Auth/tests/fixtures/auth-app/modules/ConfigCases/Application/Mail/ConfigCasesTwinResetMail";
import { unexportedResetMailClass } from "#voltis/modules/Auth/tests/fixtures/auth-app/modules/ConfigCases/Application/Mail/UnexportedResetMailHolder";
import { FailureCapture } from "#voltis/modules/Testing/Internal/Assertions/FailureCapture";
import { AuthModuleBoot } from "#voltis/modules/Testing/Internal/Auth/AuthModuleBoot";
import { AuthStatementAnswers } from "#voltis/modules/Testing/Internal/Auth/AuthStatementAnswers";
import { AuthTestWiring } from "#voltis/modules/Testing/Internal/Auth/AuthTestWiring";
import type { AuthTestWiringOptions } from "#voltis/modules/Testing/Internal/Auth/AuthTestWiring";
import { TestUsersTable } from "#voltis/modules/Testing/Internal/Auth/TestUsersTable";
import { warningsCapturedBy } from "#voltis/modules/Testing/Internal/Logging/LoggingTestHelpers";

/**
 * Whether the auth emails an app named mail classes for can be sent, as
 * the HTTP server starts, and whether a call that would send one with
 * no class names the key to add. A mistake here would otherwise be found
 * by the first person who asks for a reset link, and a failed reset email
 * is not reported to them. Each reason a class is refused stops the
 * server by the mail module's own error; an empty `app.url` stops it,
 * since every link is a full address built on it; and two warnings say
 * when a default sender is missing and when, in production, a reset or
 * magic link is sent inside the request, where its timing can tell
 * which addresses have accounts.
 */

AuthTestWiring.installIsolation();

const PASSWORD = "correct horse battery staple";

const SENT_INSIDE_REQUEST = "Auth emails are sent inside the request that asks for one";

const NO_DEFAULT_SENDER = "config/mail.ts names no default sender in mail.from";

const PRODUCTION_APP = { environment: "production", url: "https://app.test" } as const;

const SYNC_AND_DATABASE_QUEUES = {
    sync: { driver: "sync" },
    database: { driver: "database", connection: "primary" },
} as const;

/** A class on the reset base declared in this file, which the container's scan never read. */
class DeclaredOutsideTheTreeResetMail extends PasswordResetMail
{
    public override subject(): string
    {
        return "Reset";
    }
}

/** For each base, a class declared in this file, so the scan never read it. */
const UNSCANNED_CLASS_FOR_KEY: Required<AuthMailClasses> = {
    passwordReset: DeclaredOutsideTheTreeResetMail,
    firstPassword: class UnscannedFirstPasswordMail extends FirstPasswordMail { public override subject(): string { return "Set"; } },
    emailVerification: class UnscannedVerificationMail extends EmailVerificationMail { public override subject(): string { return "Verify"; } },
    magicLink: class UnscannedMagicLinkMail extends MagicLinkMail { public override subject(): string { return "Sign in"; } },
    emailChangeCode: class UnscannedChangeCodeMail extends EmailChangeCodeMail { public override subject(): string { return "Confirm"; } },
    emailChangeNotice: class UnscannedChangeNoticeMail extends EmailChangeNoticeMail { public override subject(): string { return "Changed"; } },
};

/**
 * What the server does as it starts: the routes are compiled with the
 * kernel, and the auth binding is handed every route it will answer,
 * with its built middleware.
 */
function checkAsTheServerStarts(wiring: AuthTestWiring): void
{
    wiring.harness.kernel();
    wiring.lifecycle.checkBeforeServing(wiring.harness.router.servedRoutes(wiring.harness.middlewareGlobalRegistry));
}

async function warningsLogged(wiring: AuthTestWiring, fragment: string): Promise<readonly string[]>
{
    return (await warningsCapturedBy(wiring.log)).map((warning) => warning.message).filter((message) => message.includes(fragment));
}

/**
 * The auth config of a case about where its mail is queued: `mail` as
 * the case gives it, and the hourly prune on the sync connection, where
 * it is not scheduled, so the recording queue is asked to schedule
 * nothing.
 */
function authConfigWithMail(mail: Readonly<Record<string, unknown>>): Readonly<Record<string, unknown>>
{
    return { ...AuthModuleBoot.DEFAULT_AUTH_CONFIG, mail: mail, prune: { queueConnection: "sync" } };
}

/** A wiring in production, whose auth mail goes through the queue, over `queue` as config/queue.ts. */
async function productionWiring(queue: Readonly<Record<string, unknown>>, options: AuthTestWiringOptions = {}): Promise<AuthTestWiring>
{
    return await AuthTestWiring.create({
        app: PRODUCTION_APP,
        auth: authConfigWithMail({ queued: true }),
        queue: queue,
        ...options,
    });
}

/**
 * A wiring that holds Ada with `PASSWORD`, signs her in, and routes that
 * ask for a change of address and send its code again, each answering
 * with the class and key of what the call refused with. The hash count
 * starts at none once she is signed in.
 */
async function signedInAda(mailClasses: AuthMailClasses): Promise<{ readonly wiring: AuthTestWiring; readonly send: (path: string) => Promise<Record<string, unknown>> }>
{
    const wiring = await AuthTestWiring.create({ mailClasses: mailClasses });

    wiring.database.hold(TestUsersTable.TABLE_NAME, [TestUsersTable.heldRow({ passwordHash: await wiring.hashes.make(PASSWORD) })]);
    wiring.signInRoute();
    wiring.authRoute("POST", "/email/change", async (context) => await refusalAnswer(context, async () => await context.auth.requestEmailChange({
        email: "ada.new@example.test",
        currentPassword: PASSWORD,
    })));
    wiring.authRoute("POST", "/email/change/resend", async (context) => await refusalAnswer(context, async () => await context.auth.resendEmailChangeCode()));

    const client = await wiring.signedInClient("ada@example.test", PASSWORD);

    wiring.hashes.resetCounts();

    return {
        wiring: wiring,
        send: async (path) => await (await client.send("POST", path)).response.json() as Record<string, unknown>,
    };
}

/** Answers with what `work` was refused with, by its class and the key it named. */
async function refusalAnswer(context: RouteContext, work: () => Promise<unknown>): Promise<HttpResponse>
{
    const refusal = await FailureCapture.rejection(work);

    return context.response.json({
        refusedWith: refusal instanceof AuthMailNotConfiguredError ? "AuthMailNotConfiguredError" : String(refusal),
        declarationKey: refusal instanceof AuthMailNotConfiguredError ? refusal.declarationKey : null,
    });
}

describe("as the server starts — each reason a named mail class is refused", () =>
{
    test("a class bound as a singleton is refused as not transient, since one instance could not hold each mail's props", async () =>
    {
        const wiring = await AuthTestWiring.create();

        wiring.container.singleton(AccountsPasswordResetMail, AccountsPasswordResetMail);

        const refusal = FailureCapture.thrown(() => checkAsTheServerStarts(wiring), InvalidMailClassError);

        expect(refusal.reason).toBe(InvalidMailClassReason.NotTransient);
        expect(refusal.className).toBe("AccountsPasswordResetMail");
    });

    test("a class its file does not export is refused as unexported, naming the class, which a built app could not find", async () =>
    {
        const wiring = await AuthTestWiring.create({ mailClasses: { passwordReset: unexportedResetMailClass() } });
        const refusal = FailureCapture.thrown(() => checkAsTheServerStarts(wiring), InvalidMailClassError);

        expect(refusal.reason).toBe(InvalidMailClassReason.Unexported);
        expect(refusal.className).toBe("ConfigCasesUnexportedResetMail");
        expect(refusal.message).toContain("is not exported from its file, so a built app could not find it.");
    });

    test("a class of a name two classes share is refused as ambiguous, since development cannot tell them apart", async () =>
    {
        const wiring = await AuthTestWiring.create({ mailClasses: { passwordReset: ConfigCasesTwinResetMail } });
        const refusal = FailureCapture.thrown(() => checkAsTheServerStarts(wiring), InvalidMailClassError);

        expect(refusal.reason).toBe(InvalidMailClassReason.Ambiguous);
        expect(refusal.className).toBe("ConfigCasesTwinResetMail");
    });

    test.each(Object.keys(UNSCANNED_CLASS_FOR_KEY) as (keyof AuthMailClasses)[])("a %s class declared outside the folders the app is read from is refused as unscanned: every named class is checked", async (declarationKey) =>
    {
        const wiring = await AuthTestWiring.create({ mailClasses: { [declarationKey]: UNSCANNED_CLASS_FOR_KEY[declarationKey] } });

        expect(FailureCapture.thrown(() => checkAsTheServerStarts(wiring), InvalidMailClassError).reason).toBe(InvalidMailClassReason.Unscanned);
    });

    test("one refused class among good ones still stops the server", async () =>
    {
        const wiring = await AuthTestWiring.create({ mailClasses: { ...AuthTestWiring.FIXTURE_MAIL_CLASSES, magicLink: UNSCANNED_CLASS_FOR_KEY.magicLink } });

        expect(FailureCapture.thrown(() => checkAsTheServerStarts(wiring), InvalidMailClassError).reason).toBe(InvalidMailClassReason.Unscanned);
    });

    test("the fixture's six scanned, exported classes pass, so the refusals above come from the class and not the wiring", async () =>
    {
        const wiring = await AuthTestWiring.create();

        expect(() => checkAsTheServerStarts(wiring)).not.toThrow();
    });
});

describe("as the server starts — app.url", () =>
{
    test("an empty app.url in an app whose auth mail carries links stops the server, naming app.url", async () =>
    {
        const wiring = await AuthTestWiring.create({ app: { environment: "local", url: "" } });
        const refusal = FailureCapture.thrown(() => checkAsTheServerStarts(wiring), AuthConfigInvalidError);

        expect(refusal.configKeyPath).toBe("app.url");
        expect(refusal.message).toContain("Set APP_URL to the address the app is reached at.");
    });

    test("an empty app.url stops an app that named only the verification mail too, since that mail carries the verify page's full address", async () =>
    {
        const wiring = await AuthTestWiring.create({ app: { environment: "local", url: "" }, mailClasses: { emailVerification: AccountsEmailVerificationMail } });

        expect(FailureCapture.thrown(() => checkAsTheServerStarts(wiring), AuthConfigInvalidError).configKeyPath).toBe("app.url");
    });

    test("an empty app.url does not stop an app that names no mail class, which sends no link", async () =>
    {
        const wiring = await AuthTestWiring.create({ app: { environment: "local", url: "" }, mailClasses: {} });

        expect(() => checkAsTheServerStarts(wiring)).not.toThrow();
    });

    test("a class that cannot be built is refused before app.url is judged, so the error names what to fix first", async () =>
    {
        const wiring = await AuthTestWiring.create({ app: { environment: "local", url: "" }, mailClasses: { passwordReset: unexportedResetMailClass() } });

        expect(FailureCapture.thrown(() => checkAsTheServerStarts(wiring), InvalidMailClassError).reason).toBe(InvalidMailClassReason.Unexported);
    });
});

describe("as the server starts — the default sender", () =>
{
    test("config/mail.ts with no default sender is warned of, since a mail class with no from() of its own cannot be sent", async () =>
    {
        const wiring = await AuthTestWiring.create({ mail: { default: "log", mailers: { log: { driver: "log" } } } });

        checkAsTheServerStarts(wiring);

        expect(await warningsLogged(wiring, NO_DEFAULT_SENDER)).toHaveLength(1);
    });

    test("an app with a default sender is not warned", async () =>
    {
        const wiring = await AuthTestWiring.create();

        checkAsTheServerStarts(wiring);

        expect(await warningsLogged(wiring, NO_DEFAULT_SENDER)).toEqual([]);
    });

    test("an app that names no mail class is not warned of a missing sender, since it sends no auth email", async () =>
    {
        const wiring = await AuthTestWiring.create({ mail: { default: "log", mailers: { log: { driver: "log" } } }, mailClasses: {} });

        checkAsTheServerStarts(wiring);

        expect(await warningsLogged(wiring, NO_DEFAULT_SENDER)).toEqual([]);
    });
});

describe("as the server starts — auth mail sent inside the request, in production", () =>
{
    test("auth mail queued on the sync connection is warned of once, naming the connection, since its job runs inside the call", async () =>
    {
        const wiring = await productionWiring({ default: "sync", connections: SYNC_AND_DATABASE_QUEUES });

        checkAsTheServerStarts(wiring);

        const warnings = await warningsLogged(wiring, SENT_INSIDE_REQUEST);

        expect(warnings).toHaveLength(1);
        expect(warnings[0]).toContain("auth mail is queued on the queue connection 'sync', whose driver is 'sync'");
    });

    test("auth mail queued on a database connection is not warned of: a worker sends it, so every address answers in one time", async () =>
    {
        const wiring = await productionWiring({ default: "database", connections: SYNC_AND_DATABASE_QUEUES });

        checkAsTheServerStarts(wiring);

        expect(await warningsLogged(wiring, SENT_INSIDE_REQUEST)).toEqual([]);
    });

    test("auth.mail.connection naming a sync connection is warned of though the default is a database one", async () =>
    {
        const wiring = await productionWiring(
            { default: "database", connections: SYNC_AND_DATABASE_QUEUES },
            { auth: authConfigWithMail({ queued: true, connection: "sync" }) }
        );

        checkAsTheServerStarts(wiring);

        expect((await warningsLogged(wiring, SENT_INSIDE_REQUEST))[0]).toContain("the queue connection 'sync'");
    });

    test("auth.mail.queued off is warned of, naming the setting", async () =>
    {
        const wiring = await productionWiring(
            { default: "database", connections: SYNC_AND_DATABASE_QUEUES },
            { auth: authConfigWithMail({ queued: false }) }
        );

        checkAsTheServerStarts(wiring);

        const warnings = await warningsLogged(wiring, SENT_INSIDE_REQUEST);

        expect(warnings).toHaveLength(1);
        expect(warnings[0]).toContain("auth.mail.queued is false.");
    });

    test("outside production, on the sync connection, nothing is warned of", async () =>
    {
        const wiring = await AuthTestWiring.create({
            auth: { ...AuthModuleBoot.DEFAULT_AUTH_CONFIG, mail: { queued: true } },
            queue: { default: "sync", connections: SYNC_AND_DATABASE_QUEUES },
        });

        checkAsTheServerStarts(wiring);

        expect(await warningsLogged(wiring, SENT_INSIDE_REQUEST)).toEqual([]);
    });

    test("an app that sends neither a reset link nor a magic link is not warned, since no other email answers every address alike", async () =>
    {
        const wiring = await productionWiring(
            { default: "sync", connections: SYNC_AND_DATABASE_QUEUES },
            { mailClasses: { emailVerification: AccountsEmailVerificationMail } }
        );

        checkAsTheServerStarts(wiring);

        expect(await warningsLogged(wiring, SENT_INSIDE_REQUEST)).toEqual([]);
    });

    test("an app that names no mail class at all is warned of neither, in production on the sync connection with no sender", async () =>
    {
        const wiring = await productionWiring(
            { default: "sync", connections: SYNC_AND_DATABASE_QUEUES },
            { mailClasses: {}, mail: { default: "log", mailers: { log: { driver: "log" } } } }
        );

        checkAsTheServerStarts(wiring);

        expect(await warningsLogged(wiring, SENT_INSIDE_REQUEST)).toEqual([]);
        expect(await warningsLogged(wiring, NO_DEFAULT_SENDER)).toEqual([]);
    });

    test("an app that sends only magic links is warned, as one that sends reset links is", async () =>
    {
        const wiring = await productionWiring(
            { default: "sync", connections: SYNC_AND_DATABASE_QUEUES },
            { mailClasses: { magicLink: AccountsMagicLinkMail } }
        );

        checkAsTheServerStarts(wiring);

        expect(await warningsLogged(wiring, SENT_INSIDE_REQUEST)).toHaveLength(1);
    });
});

describe("a call that would send an email the app named no class for", () =>
{
    const withoutChangeOfAddressMail: AuthMailClasses = {
        passwordReset: AccountsPasswordResetMail,
        emailVerification: AccountsEmailVerificationMail,
    };

    test("asking for a change of address throws AuthMailNotConfiguredError naming emailChangeCode, before any password is verified", async () =>
    {
        const { wiring, send } = await signedInAda(withoutChangeOfAddressMail);

        expect(await send("/email/change")).toEqual({ refusedWith: "AuthMailNotConfiguredError", declarationKey: "emailChangeCode" });
        expect(wiring.hashes.verificationCount).toBe(0);
    });

    test("sending a change's code again throws the same, naming emailChangeCode, and reads no password either", async () =>
    {
        const { wiring, send } = await signedInAda(withoutChangeOfAddressMail);

        expect(await send("/email/change/resend")).toEqual({ refusedWith: "AuthMailNotConfiguredError", declarationKey: "emailChangeCode" });
        expect(wiring.hashes.verificationCount).toBe(0);
    });

    test("an app that named the code's class but not the notice's is refused a change of address too, naming emailChangeNotice", async () =>
    {
        const { send } = await signedInAda({ ...withoutChangeOfAddressMail, emailChangeCode: AccountsEmailChangeCodeMail });

        expect(await send("/email/change")).toEqual({ refusedWith: "AuthMailNotConfiguredError", declarationKey: "emailChangeNotice" });
    });

    test("Auth.changeEmail(), which would send the notice, throws the same, naming the notice's key, and changes nothing", async () =>
    {
        const wiring = await AuthTestWiring.create({
            mailClasses: withoutChangeOfAddressMail,
            heldUsers: [TestUsersTable.heldRow()],
        });
        const refusal = await FailureCapture.rejection(async () => await wiring.auth.changeEmail(1, "ada.new@example.test"), AuthMailNotConfiguredError);

        expect([refusal.call, refusal.mailKind, refusal.declarationKey, refusal.baseClassName])
            .toEqual(["Auth.changeEmail()", AuthMailKind.EmailChangeNotice, "emailChangeNotice", "EmailChangeNoticeMail"]);
        expect(wiring.database.writeStatements()).toEqual([]);
    });

    test("Auth.changeEmail() with { notifyPreviousAddress: false } sends nothing, so it needs no class and changes the address", async () =>
    {
        const wiring = await AuthTestWiring.create({
            mailClasses: withoutChangeOfAddressMail,
            heldUsers: [TestUsersTable.heldRow()],
        });

        // The fake changes nothing an UPDATE sends, so the stamp the
        // address's UPDATE hands back is scripted, as Postgres would give it.
        AuthStatementAnswers.addressWritten(wiring.database, TestUsersTable.STORED_STAMP);

        await wiring.auth.changeEmail(1, "ada.new@example.test", { notifyPreviousAddress: false });

        const addressWrites = wiring.database.statements()
            .filter((statement) => statement.text.startsWith('update "users"') && statement.parameters.includes("ada.new@example.test"));

        expect(addressWrites).toHaveLength(1);
        expect(wiring.mailDriver.sentMails).toEqual([]);
    });
});
