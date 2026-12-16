import { describe, expect, test } from "bun:test";

import { Instant } from "#voltis/modules/DateTime/Instant";
import { MailAttachmentProblem } from "#voltis/modules/Mail/Enums/MailAttachmentProblem";
import { MailAttachmentError } from "#voltis/modules/Mail/Errors/MailAttachmentError";
import { MailHelperUnavailableError } from "#voltis/modules/Mail/Errors/MailHelperUnavailableError";
import { MailView } from "#voltis/modules/Mail/MailView";
import { MailEmbeds } from "#voltis/modules/Mail/Rendering/MailEmbeds";
import { MailLinks } from "#voltis/modules/Mail/Rendering/MailLinks";
import { MailViewRenderContext } from "#voltis/modules/Mail/Rendering/MailViewRenderContext";
import { FailureCapture } from "#voltis/modules/Testing/Internal/Assertions/FailureCapture";
import { EmbeddedContent } from "#voltis/modules/View/EmbeddedContent";
import { RenderKind } from "#voltis/modules/View/Enums/RenderKind";
import { InvalidStyleDeclarationError } from "#voltis/modules/View/Errors/InvalidStyleDeclarationError";
import { ViewHelperUnavailableError } from "#voltis/modules/View/Errors/ViewHelperUnavailableError";
import { html } from "#voltis/modules/View/Helpers/html";
import { RenderableView } from "#voltis/modules/View/RenderableView";
import { ViewRenderer } from "#voltis/modules/View/Rendering/ViewRenderer";
import { HtmlSanitiser } from "#voltis/modules/View/Sanitisation/HtmlSanitiser";
import type { Template } from "#voltis/modules/View/Template";
import type { StyleMap } from "#voltis/modules/View/Types/StyleMap";

/**
 * A mail view and the render it belongs in. Its helpers read the render
 * of an email: the links that render builds and the files it gathers.
 * Outside such a render each helper says so by name, and inside one a
 * helper whose need the app cannot meet says what is missing.
 */

/** The name of a mail view's link helper. */
type LinkHelperName = "route" | "url" | "signedRoute" | "temporarySignedRoute";

const LINK_HELPER_NAMES: LinkHelperName[] = ["route", "url", "signedRoute", "temporarySignedRoute"];

/** A mail view whose one link is built by the helper its props name. */
class OneLinkMailView extends MailView<{ readonly helperName: LinkHelperName }>
{
    public override render(): Template
    {
        return html`<a href="${ this.linkBuiltBy(this.props.helperName) }">x</a>`;
    }

    private linkBuiltBy(helperName: LinkHelperName): string
    {
        if (helperName === "route")
        {
            return this.route("orders.show", { id: 1 });
        }
        else if (helperName === "url")
        {
            return this.url("/help");
        }
        else if (helperName === "signedRoute")
        {
            return this.signedRoute("unsubscribe", { user: 1 });
        }

        return this.temporarySignedRoute("confirm", Instant.fromIso("2030-01-01T00:00:00.000Z"), { user: 1 });
    }
}

class StyledMailView extends MailView<{ readonly styleMap: StyleMap }>
{
    public override render(): Template
    {
        return html`<p style="margin: 0; ${ this.styles(this.props.styleMap) }">x</p>`;
    }
}

class EmbeddingMailView extends MailView<{ readonly paths: readonly unknown[] }>
{
    public override render(): Template
    {
        return html`<p>${ this.props.paths.map((path) => html`<img src="${ this.embed(path as string) }">`) }</p>`;
    }
}

/** A mail view that calls a helper as it is built, before any render has begun. */
class EmbedsInConstructorMailView extends MailView
{
    public constructor()
    {
        super();
        this.embed("public/img/logo.png");
    }

    public override render(): Template
    {
        return html`<p>never reached</p>`;
    }
}

const renderer = new ViewRenderer(new HtmlSanitiser());

/** The context of an email's render in an app with no HTTP module, so no link can be built. */
function mailContextWithNoLinks(): MailViewRenderContext
{
    return new MailViewRenderContext(new MailLinks(null));
}

describe("MailView", () =>
{
    test("a mail view is a view of the mail kind", () =>
    {
        const view = new StyledMailView({ styleMap: {} });

        expect(RenderableView.isRenderableView(view)).toBe(true);
        expect(RenderableView.renderKindOf(view)).toBe(RenderKind.Mail);
    });

    test("styles() writes checked declarations in kebab-case beside the template's own, leaving out a null one", () =>
    {
        const rendered = renderer.renderWithContext(
            new StyledMailView({ styleMap: { backgroundColor: "#fff", lineHeight: 1.5, color: null } }),
            mailContextWithNoLinks()
        );

        expect(rendered).toBe("<p style=\"margin: 0; background-color: #fff; line-height: 1.5;\">x</p>");
    });

    test("styles() refuses a value that would start a second declaration, naming the property", () =>
    {
        const refused = FailureCapture.thrown(
            () => renderer.renderWithContext(new StyledMailView({ styleMap: { color: "red; position: fixed" } }), mailContextWithNoLinks()),
            InvalidStyleDeclarationError
        );

        expect(refused.propertyName).toBe("color");
    });

    test.each(LINK_HELPER_NAMES)("%s() in an app with no HTTP module is refused by the helper's name, saying there is nothing to build a link with", (helperName) =>
    {
        const unavailable = FailureCapture.thrown(
            () => renderer.renderWithContext(new OneLinkMailView({ helperName: helperName }), mailContextWithNoLinks()),
            MailHelperUnavailableError
        );

        expect(unavailable.helperName).toBe(helperName);
        expect(unavailable.message).toContain("this app has no HTTP module");
    });

    test.each(LINK_HELPER_NAMES)("%s() in a render of the mail kind that is not a mail's own is refused, saying the view is not being rendered as part of a mail", (helperName) =>
    {
        const contextOfAnotherMaker = { kind: RenderKind.Mail, nonce: null, sessionReader: () => null, urlBuilder: () => null };
        const unavailable = FailureCapture.thrown(
            () => renderer.renderWithContext(new OneLinkMailView({ helperName: helperName }), contextOfAnotherMaker),
            MailHelperUnavailableError
        );

        expect(unavailable.helperName).toBe(helperName);
        expect(unavailable.message).toContain("this mail view is not being rendered as part of a mail");
    });

    test("embed() in a render that is not a mail's own is refused the same way, by its name", () =>
    {
        const contextOfAnotherMaker = { kind: RenderKind.Mail, nonce: null, sessionReader: () => null, urlBuilder: () => null };
        const unavailable = FailureCapture.thrown(
            () => renderer.renderWithContext(new EmbeddingMailView({ paths: ["public/img/logo.png"] }), contextOfAnotherMaker),
            MailHelperUnavailableError
        );

        expect(unavailable.helperName).toBe("embed");
    });

    test("a helper called as the view is built, before its render, is refused as called outside the render", () =>
    {
        const unavailable = FailureCapture.thrown(() => new EmbedsInConstructorMailView(), ViewHelperUnavailableError);

        expect(unavailable.message).toContain("it can be called only while the view renders");
    });
});

describe("MailView.embed() — what the render gathers", () =>
{
    test("each path is written as a cid: address and noted once, in the order first embedded, a repeated path under one id", () =>
    {
        const context = mailContextWithNoLinks();
        const rendered = renderer.renderWithContext(
            new EmbeddingMailView({ paths: ["public/img/logo.png", "public/img/badge.png", "public/img/logo.png"] }),
            context
        );
        const files = context.embeds.files();

        expect(files.map((file) => file.path)).toEqual(["public/img/logo.png", "public/img/badge.png"]);
        expect(rendered).toBe(
            `<p><img src="cid:${files[0]?.contentId}"><img src="cid:${files[1]?.contentId}"><img src="cid:${files[0]?.contentId}"></p>`
        );
        expect(files[0]?.contentId).not.toBe(files[1]?.contentId);
    });

    test.each([
        ["an empty path", ""],
        ["white space alone", "  "],
        ["a number", 7],
        ["null", null],
        ["an object", { path: "public/img/logo.png" }],
    ])("%s is refused as not a path, and nothing is noted", (_label, path) =>
    {
        const context = mailContextWithNoLinks();
        const refused = FailureCapture.thrown(
            () => renderer.renderWithContext(new EmbeddingMailView({ paths: [path] }), context),
            MailAttachmentError
        );

        expect(refused.problem).toBe(MailAttachmentProblem.InvalidPath);
        expect(refused.message).toStartWith("embed() takes the file's path as text");
        expect(context.embeds.files()).toEqual([]);
    });

    test("two paths that differ only in how they are written are noted as two files, since a path is not resolved until the mail is built", () =>
    {
        const embeds = new MailEmbeds();
        const first = embeds.embed("public/img/logo.png");
        const second = embeds.embed("./public/img/logo.png");

        expect(EmbeddedContent.isEmbeddedContent(first)).toBe(true);
        expect(first.contentId).not.toBe(second.contentId);
        expect(embeds.files()).toHaveLength(2);
    });
});

describe("MailViewRenderContext", () =>
{
    test("it is of the mail kind, with no nonce, no session and no page links, and each email has files of its own", () =>
    {
        const firstEmail = mailContextWithNoLinks();
        const secondEmail = mailContextWithNoLinks();

        firstEmail.embeds.embed("public/img/logo.png");

        expect(firstEmail.kind).toBe(RenderKind.Mail);
        expect(firstEmail.nonce).toBeNull();
        expect(firstEmail.sessionReader()).toBeNull();
        expect(firstEmail.urlBuilder()).toBeNull();
        expect(secondEmail.embeds.files()).toEqual([]);
    });

    test("only a context the class made is recognised as a mail's render", () =>
    {
        expect(MailViewRenderContext.isMailViewRenderContext(mailContextWithNoLinks())).toBe(true);
        expect(MailViewRenderContext.isMailViewRenderContext({ kind: RenderKind.Mail, nonce: null, links: new MailLinks(null), embeds: new MailEmbeds() })).toBe(false);
        expect(MailViewRenderContext.isMailViewRenderContext(null)).toBe(false);
    });
});
