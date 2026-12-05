import { afterEach, describe, expect, test } from "bun:test";
import { AuthMailKind } from "@voltis/modules/Auth/Enums/AuthMailKind";
import { AuthFrameworkModuleMissingError } from "@voltis/modules/Auth/Errors/AuthFrameworkModuleMissingError";
import { AuthMailNotSentError } from "@voltis/modules/Auth/Errors/AuthMailNotSentError";
import { AuthLinkAddress } from "@voltis/modules/Auth/Internal/AuthLinkAddress";
import { AuthMailSender } from "@voltis/modules/Auth/Internal/AuthMailSender";
import { Passwords } from "@voltis/modules/Auth/Passwords";
import type { ServiceContainer } from "@voltis/modules/Container/ServiceContainer";
import type { ServiceConstructor } from "@voltis/modules/Container/Types/ServiceConstructor";
import { DatabaseManager } from "@voltis/modules/Database/DatabaseManager";
import type { HttpResponse } from "@voltis/modules/Http/HttpResponse";
import { RouteUrlMaterialiser } from "@voltis/modules/Http/Routing/RouteUrlMaterialiser";
import { Router } from "@voltis/modules/Http/Routing/Router";
import type { RouteContext } from "@voltis/modules/Http/Routing/Types/RouteHandler";
import { InvalidApplicationUrlError } from "@voltis/modules/Http/Url/InvalidApplicationUrlError";
import { UrlGenerator } from "@voltis/modules/Http/Url/UrlGenerator";
import { UrlSigner } from "@voltis/modules/Http/Url/UrlSigner";
import { FailureCapture } from "@voltis/modules/Testing/Internal/Assertions/FailureCapture";
import { authConfig } from "@voltis/modules/Testing/Internal/Auth/AuthFixtureDefaults";
import { AuthMailReading } from "@voltis/modules/Testing/Internal/Auth/AuthMailReading";
import { AuthModuleBoot } from "@voltis/modules/Testing/Internal/Auth/AuthModuleBoot";
import type { RegisteredAuthModule } from "@voltis/modules/Testing/Internal/Auth/AuthModuleBoot";
import { AuthTestWiring } from "@voltis/modules/Testing/Internal/Auth/AuthTestWiring";
import { TestUsersTable } from "@voltis/modules/Testing/Internal/Auth/TestUsersTable";
import { installTestConfigRepository } from "@voltis/modules/Testing/Internal/Config/ConfigTestHelpers";
import { createTestServiceContainer } from "@voltis/modules/Testing/Internal/Container/TestContainerHelpers";
import { FakeOrmDatabase } from "@voltis/modules/Testing/Internal/Database/FakeOrmDatabase";
import { makeEncryptionManager } from "@voltis/modules/Testing/Internal/Encryption/EncryptionTestHelpers";

/**
 * The address a mailed link opens: the full URL of the app's own page
 * for that link, `auth.pages` on `app.url`, with the token as its one
 * query parameter, and the verify page's address with no query at all.
 *
 * Nothing in it is built from a request, so a link is the same whichever
 * host the request that asked for it arrived on. These cases pin each
 * page, a token read back exactly, a request on another host, an
 * `app.url` that holds a path or is empty, and a kernel with no Http
 * module, and that an address which cannot be built is a send that
 * failed, which takes the link back.
 */

/** A token in the shape a link's token has. */
const TOKEN = "QEwKd6HsWsy5E5SknoXGWeHtmgcFyr5lbnexVTyz9jI";

/** A URL generator over an empty router, building on `applicationUrl`, as the Http module builds one over `app.url`. */
function urlGeneratorOn(applicationUrl: string): UrlGenerator
{
    const router = new Router().compile(createTestServiceContainer());

    return new UrlGenerator(
        router.namedRouteRegistry(),
        router.controllerActionRouteIndex(),
        new RouteUrlMaterialiser(),
        new UrlSigner(makeEncryptionManager()),
        () => applicationUrl
    );
}

/** A container holding `urlGenerator` where the Http module registers it. */
function containerWith(urlGenerator: UrlGenerator): ServiceContainer
{
    const container = createTestServiceContainer();

    // The container only uses the class as a lookup token, as the Http module's own registration does.
    container.registerFrameworkSingleton(UrlGenerator as unknown as ServiceConstructor<UrlGenerator>, urlGenerator, "UrlGenerator");

    return container;
}

/** The fixture's pages, as config/auth.ts names them. */
const PAGES = authConfig.pages;

AuthTestWiring.installIsolation();

describe("AuthLinkAddress — each link built on app.url, from the page config/auth.ts names", () =>
{
    test.each([
        ["a reset link opens the reset page", AuthMailKind.PasswordReset, "/reset-password"],
        ["a first-password link opens the set-password page", AuthMailKind.FirstPassword, "/set-password"],
        ["a magic link opens the magic link page", AuthMailKind.MagicLink, "/sign-in/link"],
    ] as const)("%s, with the link's token as its query", async (_description, kind, pagePath) =>
    {
        const wiring = await AuthTestWiring.create();
        const linkAddress = new AuthLinkAddress(wiring.container, PAGES);

        expect(await linkAddress.of(kind, TOKEN)).toBe(`${AuthTestWiring.APPLICATION_URL}${pagePath}?token=${TOKEN}`);
    });

    test("the token is the link's one query parameter, and reads back exactly as it was made", async () =>
    {
        const wiring = await AuthTestWiring.create();

        const link = new URL(await new AuthLinkAddress(wiring.container, PAGES).of(AuthMailKind.PasswordReset, TOKEN));

        expect([...link.searchParams.keys()]).toEqual([AuthLinkAddress.TOKEN_PARAMETER]);
        expect(link.searchParams.get(AuthLinkAddress.TOKEN_PARAMETER)).toBe(TOKEN);
    });

    test("the verify page's address carries no query at all, so opening it proves nothing by itself", async () =>
    {
        const wiring = await AuthTestWiring.create();

        expect(await new AuthLinkAddress(wiring.container, PAGES).ofVerifyEmailPage()).toBe(`${AuthTestWiring.APPLICATION_URL}/verify-email`);
    });

    test("a mailed link opens the page the app named in config/auth.ts", async () =>
    {
        const wiring = await AuthTestWiring.create({
            heldUsers: [TestUsersTable.heldRow()],
            auth: { ...AuthModuleBoot.DEFAULT_AUTH_CONFIG, pages: { ...PAGES, resetPassword: "/account/password/choose" } },
        });

        await Passwords.sendResetLink("ada@example.test");

        expect(AuthMailReading.lastSentTo(wiring.mailDriver.sentMails, "ada@example.test").link)
            .toStartWith(`${AuthTestWiring.APPLICATION_URL}/account/password/choose?token=`);
    });

    test("a link asked for by a request that arrived on another host is still built on app.url, never on the request's host", async () =>
    {
        const wiring = await AuthTestWiring.create({ heldUsers: [TestUsersTable.heldRow()] });

        wiring.webRoute("GET", "/ask-for-a-reset-link", async function(context: RouteContext): Promise<HttpResponse>
        {
            await Passwords.sendResetLink("ada@example.test");

            return context.response.noContent();
        });

        const sent = await wiring.harness.send("/ask-for-a-reset-link", {
            origin: "http://attacker.test",
            headers: { "X-Forwarded-Host": "attacker.test", "X-Forwarded-Proto": "https" },
        });

        expect(sent.response.status).toBe(204);
        expect(AuthMailReading.lastSentTo(wiring.mailDriver.sentMails, "ada@example.test").link)
            .toStartWith(`${AuthTestWiring.APPLICATION_URL}/reset-password?token=`);
    });
});

describe("AuthLinkAddress — app.url of another shape, and no Http module", () =>
{
    test("an app.url that holds a path has each link built under that path", async () =>
    {
        const linkAddress = new AuthLinkAddress(containerWith(urlGeneratorOn("https://example.test/portal")), PAGES);

        expect(await linkAddress.of(AuthMailKind.MagicLink, TOKEN)).toBe(`https://example.test/portal/sign-in/link?token=${TOKEN}`);
        expect(await linkAddress.ofVerifyEmailPage()).toBe("https://example.test/portal/verify-email");
    });

    test.each([
        ["a link", async (linkAddress: AuthLinkAddress) => await linkAddress.of(AuthMailKind.PasswordReset, TOKEN)],
        ["the verify page's address", async (linkAddress: AuthLinkAddress) => await linkAddress.ofVerifyEmailPage()],
    ])("with app.url empty, %s cannot be built, and is refused with InvalidApplicationUrlError", async (_description, buildAddress) =>
    {
        const linkAddress = new AuthLinkAddress(containerWith(urlGeneratorOn("")), PAGES);

        await FailureCapture.rejection(async () => await buildAddress(linkAddress), InvalidApplicationUrlError);
    });

    test("a kernel with no Http module is refused with AuthFrameworkModuleMissingError naming Http, when the first link is built", async () =>
    {
        const linkAddress = new AuthLinkAddress(createTestServiceContainer(), PAGES);

        const refusal = await FailureCapture.rejection(async () => await linkAddress.of(AuthMailKind.PasswordReset, TOKEN), AuthFrameworkModuleMissingError);

        expect(refusal.moduleName).toBe("Http");
    });
});

describe("AuthLinkAddress — an address that cannot be built, as the mail sender meets it", () =>
{
    const databases: FakeOrmDatabase[] = [];
    const bootedModules: RegisteredAuthModule[] = [];

    afterEach(async () =>
    {
        for (const booted of bootedModules.splice(0))
        {
            await booted.authModule.shutdown(booted.container);
        }

        for (const database of databases.splice(0))
        {
            await database.release();
        }
    });

    /**
     * The Auth module booted on `container`, which has the Database
     * module's manager over a fake database holding Ada, and has
     * configured auth with the fixture's mail classes.
     */
    async function bootedOn(container: ServiceContainer): Promise<{ readonly booted: RegisteredAuthModule; readonly database: FakeOrmDatabase }>
    {
        const database = FakeOrmDatabase.bind();

        databases.push(database);
        database.hold(TestUsersTable.TABLE_NAME, [TestUsersTable.heldRow()]);

        // The container only uses the class as a lookup token, as the Database module's own registration does.
        container.registerFrameworkSingleton(DatabaseManager as unknown as ServiceConstructor<DatabaseManager>, database.manager, "DatabaseManager");

        const booted = await AuthModuleBoot.boot(installTestConfigRepository(), { container: container, databaseManager: database.manager });

        bootedModules.push(booted);
        booted.auth.configure({ users: TestUsersTable.forAuthConfigure(TestUsersTable.bigint), mail: AuthTestWiring.FIXTURE_MAIL_CLASSES });

        return { booted: booted, database: database };
    }

    /** The reset link the sender made for Ada, by the id its INSERT sent, and the DELETE of that id, if one was sent. */
    function linkInsertAndWithdrawal(database: FakeOrmDatabase): { readonly insertedLinkId: unknown; readonly withdrawnLinkIds: readonly unknown[] }
    {
        const statements = database.statements();

        return {
            insertedLinkId: statements.find((statement) => statement.text.startsWith('insert into "reset_tokens"'))?.parameters[0],
            withdrawnLinkIds: statements
                .filter((statement) => statement.text.startsWith('delete from "reset_tokens" where "reset_tokens"."id"'))
                .map((statement) => statement.parameters[0]),
        };
    }

    test("with app.url empty, a reset link is a send that failed: AuthMailNotSentError with the URL's refusal as its cause, and the link made for it is deleted", async () =>
    {
        const { booted, database } = await bootedOn(containerWith(urlGeneratorOn("")));
        const sender = await booted.container.resolve(AuthMailSender as unknown as ServiceConstructor<AuthMailSender>);

        const failure = await FailureCapture.rejection(async () => await sender.send({ kind: AuthMailKind.PasswordReset, userId: 1 }), AuthMailNotSentError);
        const { insertedLinkId, withdrawnLinkIds } = linkInsertAndWithdrawal(database);

        expect(failure.cause).toBeInstanceOf(InvalidApplicationUrlError);
        expect(withdrawnLinkIds).toEqual([insertedLinkId]);
        expect(booted.mailDriver?.sentMails).toEqual([]);
    });

    test("with no Http module, the sender throws the Auth module's own error unchanged, and still deletes the link made for it", async () =>
    {
        const { booted, database } = await bootedOn(createTestServiceContainer());
        const sender = await booted.container.resolve(AuthMailSender as unknown as ServiceConstructor<AuthMailSender>);

        const failure = await FailureCapture.rejection(
            async () => await sender.send({ kind: AuthMailKind.PasswordReset, userId: 1 }),
            AuthFrameworkModuleMissingError
        );
        const { insertedLinkId, withdrawnLinkIds } = linkInsertAndWithdrawal(database);

        expect(failure.moduleName).toBe("Http");
        expect(withdrawnLinkIds).toEqual([insertedLinkId]);
    });
});
