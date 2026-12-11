import { beforeAll, describe, expect, test } from "bun:test";
import { fileURLToPath } from "node:url";

import { RequestScopeChannel } from "#voltis/modules/Container/RequestScope/RequestScopeFrame";
import type { ServiceContainer } from "#voltis/modules/Container/ServiceContainer";
import type { ServiceConstructor } from "#voltis/modules/Container/Types/ServiceConstructor";
import { Instant } from "#voltis/modules/DateTime/Instant";
import { HttpResponse } from "#voltis/modules/Http/HttpResponse";
import { Router } from "#voltis/modules/Http/Routing/Router";
import { RouteUrlMaterialiser } from "#voltis/modules/Http/Routing/RouteUrlMaterialiser";
import { MissingRouteParameterError } from "#voltis/modules/Http/Routing/Errors/MissingRouteParameterError";
import { UnknownRouteNameError } from "#voltis/modules/Http/Routing/Errors/UnknownRouteNameError";
import { UrlGenerator } from "#voltis/modules/Http/Url/UrlGenerator";
import { UrlSigner } from "#voltis/modules/Http/Url/UrlSigner";
import { MailHelperUnavailableError } from "#voltis/modules/Mail/Errors/MailHelperUnavailableError";
import type { OutgoingMail } from "#voltis/modules/Mail/Types/OutgoingMail";
import { FailureCapture } from "#voltis/modules/Testing/Internal/Assertions/FailureCapture";
import { ScannedFixtureTree } from "#voltis/modules/Testing/Internal/Container/ScannedFixtureTree";
import { createTestServiceContainer } from "#voltis/modules/Testing/Internal/Container/TestContainerHelpers";
import { makeEncryptionManager } from "#voltis/modules/Testing/Internal/Encryption/EncryptionTestHelpers";
import { testContext } from "#voltis/modules/Testing/Internal/Http/TestRequestFactory";
import { TestJobContexts } from "#voltis/modules/Testing/Internal/Job/TestJobContexts";
import { MailTestWiring } from "#voltis/modules/Testing/Internal/Mail/MailTestWiring";
import { runInTestRequestScope } from "#voltis/modules/Testing/Internal/RequestScope/RequestScopeTestHelpers";
import { RenderingLinksMail } from "../fixtures/mail-classes-app/modules/Rendering/Application/Mail/RenderingLinksMail";
import type { RenderingLinksMailProps } from "../fixtures/mail-classes-app/modules/Rendering/Application/Mail/RenderingLinksMail";
import { RenderingRouteNamedMail } from "../fixtures/mail-classes-app/modules/Rendering/Application/Mail/RenderingRouteNamedMail";
import { RenderingLinksMailView } from "../fixtures/mail-classes-app/modules/Rendering/Application/Mail/Views/RenderingLinksMailView";

/**
 * The links a mail builds, from its mail class and from its mail view.
 * Every one is a full URL on the app's own address, `app.url`, whatever
 * code sends the mail and whatever a request says of its host: an inbox
 * has no page to read a path against, and a mail is often built with no
 * request at all. A signed link a mail carries is one the app accepts.
 */

const MAIL_CLASSES_APP_PATH: string = fileURLToPath(new URL("../fixtures/mail-classes-app", import.meta.url));

const APPLICATION_URL: string = "https://app.example.test";

/** The four link helpers a mail class and a mail view share. */
const LINK_HELPER_NAMES = ["route", "url", "signedRoute", "temporarySignedRoute"] as const;

type LinkHelperName = typeof LINK_HELPER_NAMES[number];

type LinksByHelper = Readonly<Record<LinkHelperName, string>>;

/** A link that stops working long after any run of this suite. */
const LINKS_MAIL_PROPS: RenderingLinksMailProps = { orderId: 42, userId: 7, confirmBeforeIso: "2099-01-01T00:00:00.000Z" };

/** The unsigned links the fixture's mail builds on `APPLICATION_URL`. */
const EXPECTED_ROUTE_LINK: string = `${APPLICATION_URL}/orders/42?tab=items`;

const EXPECTED_URL_LINK: string = `${APPLICATION_URL}/help?topic=orders`;

/** A mail app with an HTTP module's URL generator on its container: the wiring, and what verifies a signed link it built. */
type LinkingMailApp = {
    readonly wiring: MailTestWiring;

    /** Whether the app would accept `signedUrl` as a request: routed, then its signature and expiry checked. */
    acceptsSignedLink(signedUrl: string): boolean;
};

let mailClassesTree: ScannedFixtureTree;

/** The routes the fixture's mails link to, compiled. */
function compiledRouter(): Router
{
    const router = new Router();
    const answerWithNothing = (): HttpResponse => new HttpResponse();

    router.get("/orders/:id", answerWithNothing).name("orders.show");
    router.get("/unsubscribe/:user", answerWithNothing).name("unsubscribe");
    router.get("/confirm/:user", answerWithNothing).name("confirm");
    router.compile(createTestServiceContainer());

    return router;
}

/**
 * A mail app whose container holds a URL generator on `applicationUrl`,
 * as the HTTP module registers one. The generator is registered before
 * the wiring is built, since the Mail module reads it at its first mail.
 */
async function linkingMailApp(applicationUrl: string = APPLICATION_URL): Promise<LinkingMailApp>
{
    const router = compiledRouter();
    const urlGenerator = new UrlGenerator(
        router.namedRouteRegistry(),
        router.controllerActionRouteIndex(),
        new RouteUrlMaterialiser(),
        new UrlSigner(makeEncryptionManager()),
        () => applicationUrl
    );
    const container = mailClassesTree.createContainer();

    // The container only uses the class as a lookup token, as the HTTP
    // module's own registration does.
    container.registerFrameworkSingleton(UrlGenerator as unknown as ServiceConstructor<UrlGenerator>, urlGenerator, "UrlGenerator");

    return {
        wiring: await MailTestWiring.create({ container: container, applicationUrl: applicationUrl }),
        acceptsSignedLink: function(signedUrl: string): boolean
        {
            const context = testContext(new Request(signedUrl));

            router.resolve(context);

            return urlGenerator.hasValidSignature(context.request);
        },
    };
}

/** The links the mail class built for the text body, read from the line each helper's name starts. */
function linksInTextOf(mail: OutgoingMail): LinksByHelper
{
    const linkAfter = (helperName: LinkHelperName): string =>
    {
        const line = (mail.text ?? "").split("\n").find((textLine) => textLine.startsWith(`${helperName} `));

        return line === undefined ? "" : line.slice(helperName.length + 1);
    };

    return {
        route: linkAfter("route"),
        url: linkAfter("url"),
        signedRoute: linkAfter("signedRoute"),
        temporarySignedRoute: linkAfter("temporarySignedRoute"),
    };
}

/** The links the mail view built for the HTML body, read from the element named for each helper, as a browser would decode them. */
function linksInHtmlOf(html: string | null): LinksByHelper
{
    const linkOf = (helperName: LinkHelperName): string =>
    {
        const writtenLink = new RegExp(`<a id="${helperName}" href="([^"]*)"`).exec(html ?? "")?.[1] ?? "";

        return writtenLink.replaceAll("&amp;", "&");
    };

    return {
        route: linkOf("route"),
        url: linkOf("url"),
        signedRoute: linkOf("signedRoute"),
        temporarySignedRoute: linkOf("temporarySignedRoute"),
    };
}

beforeAll(async () =>
{
    mailClassesTree = await ScannedFixtureTree.scan(MAIL_CLASSES_APP_PATH);
});

describe("the links a mail builds", () =>
{
    test("each helper of a mail class, in its text body, builds a full URL on app.url: a route with its parameters, and a path with its query", async () =>
    {
        const { wiring } = await linkingMailApp();

        await wiring.manager.to("ada@example.test").send(RenderingLinksMail, LINKS_MAIL_PROPS);

        const links = linksInTextOf(wiring.driver().sentMails[0] as OutgoingMail);

        expect(links.route).toBe(EXPECTED_ROUTE_LINK);
        expect(links.url).toBe(EXPECTED_URL_LINK);
        expect(links.signedRoute).toStartWith(`${APPLICATION_URL}/unsubscribe/7?signature=`);
        expect(links.temporarySignedRoute).toStartWith(`${APPLICATION_URL}/confirm/7?signature=`);
    });

    test("each helper of a mail view, in the HTML body, builds the same links as the mail class's own helpers", async () =>
    {
        const { wiring } = await linkingMailApp();

        await wiring.manager.to("ada@example.test").send(RenderingLinksMail, LINKS_MAIL_PROPS);

        const [sentMail] = wiring.driver().sentMails;

        expect(linksInHtmlOf(sentMail?.html ?? null)).toEqual(linksInTextOf(sentMail as OutgoingMail));
    });

    test("a mail view sent as an inline mail's HTML body builds its links too, with no mail class behind it", async () =>
    {
        const { wiring } = await linkingMailApp();

        await wiring.manager.to("ada@example.test").send({
            subject: "Inline",
            html: new RenderingLinksMailView({ orderId: 42, userId: 7, confirmBefore: Instant.fromIso(LINKS_MAIL_PROPS.confirmBeforeIso) }),
        });

        const links = linksInHtmlOf(wiring.driver().sentMails[0]?.html ?? null);

        expect(links.route).toBe(EXPECTED_ROUTE_LINK);
        expect(links.url).toBe(EXPECTED_URL_LINK);
    });

    test("a path held in app.url is part of every link, so a mail's links reach an app served under one", async () =>
    {
        const { wiring } = await linkingMailApp("https://app.example.test/shop");

        await wiring.manager.to("ada@example.test").send(RenderingLinksMail, LINKS_MAIL_PROPS);

        const links = linksInTextOf(wiring.driver().sentMails[0] as OutgoingMail);

        expect(links.route).toBe("https://app.example.test/shop/orders/42?tab=items");
        expect(links.url).toBe("https://app.example.test/shop/help?topic=orders");
        expect(links.signedRoute).toStartWith("https://app.example.test/shop/unsubscribe/7?signature=");
    });

    test("an address starting // handed to url() is kept on the app's own address, so a mail cannot be made to link to another host", async () =>
    {
        const { wiring } = await linkingMailApp();

        await wiring.manager.to("ada@example.test").send(RenderingRouteNamedMail, { target: "//evil.test/claim", linksToPath: true });

        const link = wiring.driver().sentMails[0]?.text ?? "";

        expect(new URL(link).host).toBe("app.example.test");
    });
});

describe("a signed link a mail carries", () =>
{
    test("signedRoute()'s link, from the mail class and from the mail view, is one the app accepts, and stops being one when any part of it is changed", async () =>
    {
        const { wiring, acceptsSignedLink } = await linkingMailApp();

        await wiring.manager.to("ada@example.test").send(RenderingLinksMail, LINKS_MAIL_PROPS);

        const [sentMail] = wiring.driver().sentMails;
        const fromTheClass = linksInTextOf(sentMail as OutgoingMail).signedRoute;
        const fromTheView = linksInHtmlOf(sentMail?.html ?? null).signedRoute;

        expect(acceptsSignedLink(fromTheClass)).toBe(true);
        expect(acceptsSignedLink(fromTheView)).toBe(true);
        expect(acceptsSignedLink(fromTheClass.replace("/unsubscribe/7", "/unsubscribe/8"))).toBe(false);
    });

    test("temporarySignedRoute()'s link is accepted before its time, and one built with a time already passed is not", async () =>
    {
        const { wiring, acceptsSignedLink } = await linkingMailApp();

        await wiring.manager.to("ada@example.test").send(RenderingLinksMail, LINKS_MAIL_PROPS);
        await wiring.manager.to("ada@example.test").send(RenderingLinksMail, { ...LINKS_MAIL_PROPS, confirmBeforeIso: "2001-01-01T00:00:00.000Z" });

        const [stillValid, alreadyExpired] = wiring.driver().sentMails;

        expect(acceptsSignedLink(linksInTextOf(stillValid as OutgoingMail).temporarySignedRoute)).toBe(true);
        expect(acceptsSignedLink(linksInHtmlOf(stillValid?.html ?? null).temporarySignedRoute)).toBe(true);
        expect(acceptsSignedLink(linksInTextOf(alreadyExpired as OutgoingMail).temporarySignedRoute)).toBe(false);
    });

    test("a previewed mail holds the links a sent one would, a working signed link among them", async () =>
    {
        const { wiring, acceptsSignedLink } = await linkingMailApp();
        const preview = await wiring.manager.to("ada@example.test").preview(RenderingLinksMail, LINKS_MAIL_PROPS);
        const links = linksInHtmlOf(preview.html);

        expect(links.route).toBe(EXPECTED_ROUTE_LINK);
        expect(acceptsSignedLink(links.signedRoute)).toBe(true);
    });
});

describe("wherever a mail is sent from, its links are the same", () =>
{
    /**
     * Sends the fixture's mail by `sendFrom`, which runs the send somewhere
     * and is handed the app's own container to open a scope with, and
     * reads the links of both bodies.
     */
    async function linksSentFrom(
        sendFrom: (send: () => Promise<unknown>, container: ServiceContainer) => Promise<unknown>
    ): Promise<{ readonly inText: LinksByHelper; readonly inHtml: LinksByHelper }>
    {
        const { wiring } = await linkingMailApp();

        await sendFrom(
            async () => await wiring.manager.to("ada@example.test").send(RenderingLinksMail, LINKS_MAIL_PROPS),
            wiring.container
        );

        const [sentMail] = wiring.driver().sentMails;

        return { inText: linksInTextOf(sentMail as OutgoingMail), inHtml: linksInHtmlOf(sentMail?.html ?? null) };
    }

    let linksSentFromNoScope: { readonly inText: LinksByHelper; readonly inHtml: LinksByHelper };

    beforeAll(async () =>
    {
        linksSentFromNoScope = await linksSentFrom(async (send) => await send());
    });

    test("with no scope around the send, every link is built, since a mail's links need no request", () =>
    {
        expect(linksSentFromNoScope.inText.route).toBe(EXPECTED_ROUTE_LINK);
        expect(linksSentFromNoScope.inHtml.url).toBe(EXPECTED_URL_LINK);
        expect(LINK_HELPER_NAMES.every((helperName) => linksSentFromNoScope.inText[helperName].startsWith(`${APPLICATION_URL}/`))).toBe(true);
    });

    test("from a request that names another host, the links are still on app.url, and nothing of the request is in them", async () =>
    {
        const hostileRequest = new Request("http://evil.test/orders", {
            headers: { "Host": "evil.test", "X-Forwarded-Host": "evil.test", "X-Forwarded-Proto": "http" },
        });
        const links = await linksSentFrom(async (send) => await runInTestRequestScope(send, {
            channel: RequestScopeChannel.HTTP,
            channelContext: testContext(hostileRequest),
        }));

        expect(links).toEqual(linksSentFromNoScope);
        expect(JSON.stringify(links)).not.toContain("evil.test");
    });

    test("from a job's attempt, the links are the same", async () =>
    {
        const links = await linksSentFrom(async (send) => await runInTestRequestScope(send, {
            channel: RequestScopeChannel.JOB,
            channelContext: TestJobContexts.of(),
        }));

        expect(links).toEqual(linksSentFromNoScope);
    });

    test("from a console command, the links are the same", async () =>
    {
        const links = await linksSentFrom(async (send) => await runInTestRequestScope(send, { channel: RequestScopeChannel.CONSOLE }));

        expect(links).toEqual(linksSentFromNoScope);
    });

    test("from work run with container.runInScope(), the links are the same", async () =>
    {
        const links = await linksSentFrom(async (send, container) => await container.runInScope(send));

        expect(links).toEqual(linksSentFromNoScope);
    });
});

describe("a link that cannot be built", () =>
{
    test("in an app with no HTTP module, a mail class's link helper is refused by its name, and nothing is sent", async () =>
    {
        const wiring = await MailTestWiring.create({ container: mailClassesTree.createContainer() });
        const unavailable = await FailureCapture.rejection(
            async () => await wiring.manager.to("ada@example.test").send(RenderingLinksMail, LINKS_MAIL_PROPS),
            MailHelperUnavailableError
        );

        expect(unavailable.helperName).toBe("route");
        expect(unavailable.message).toContain("this app has no HTTP module");
        expect(wiring.driver().sentMails).toEqual([]);
    });

    test("in an app with no HTTP module, a mail view's link helper is refused the same way", async () =>
    {
        const wiring = await MailTestWiring.create({ container: mailClassesTree.createContainer() });
        const unavailable = await FailureCapture.rejection(
            async () => await wiring.manager.to("ada@example.test").send({
                subject: "Inline",
                html: new RenderingLinksMailView({ orderId: 42, userId: 7, confirmBefore: Instant.fromIso(LINKS_MAIL_PROPS.confirmBeforeIso) }),
            }),
            MailHelperUnavailableError
        );

        expect(unavailable.helperName).toBe("route");
        expect(unavailable.message).toContain("there is nothing to build a link with");
        expect(wiring.driver().sentMails).toEqual([]);
    });

    test("a route name the app does not have fails the mail with the router's own error, and nothing is sent", async () =>
    {
        const { wiring } = await linkingMailApp();
        const unknownRoute = await FailureCapture.rejection(
            async () => await wiring.manager.to("ada@example.test").send(RenderingRouteNamedMail, { target: "orders.missing", linksToPath: false }),
            UnknownRouteNameError
        );

        expect(unknownRoute.message).toContain("orders.missing");
        expect(wiring.driver().sentMails).toEqual([]);
    });

    test("a route built without a parameter its path needs fails the mail with the router's own error, naming the parameter, and nothing is sent", async () =>
    {
        const { wiring } = await linkingMailApp();
        // orders.show is /orders/:id; the mail builds it with no parameters.
        const missingParameter = await FailureCapture.rejection(
            async () => await wiring.manager.to("ada@example.test").send(RenderingRouteNamedMail, { target: "orders.show", linksToPath: false }),
            MissingRouteParameterError
        );

        expect(missingParameter.routeName).toBe("orders.show");
        expect(missingParameter.parameterName).toBe("id");
        expect(wiring.driver().sentMails).toEqual([]);
    });
});
