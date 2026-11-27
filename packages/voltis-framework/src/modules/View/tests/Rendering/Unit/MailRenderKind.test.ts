import { afterEach, beforeEach, describe, expect, test } from "bun:test";

import { FailureCapture } from "@voltis/modules/Testing/Internal/Assertions/FailureCapture";
import { installCapturingLogger, warningsCapturedBy } from "@voltis/modules/Testing/Internal/Logging/LoggingTestHelpers";
import type { CapturingTransport } from "@voltis/modules/Testing/Internal/Logging/LoggingTestHelpers";
import type { ViewRenderContext } from "@voltis/modules/View/Contracts/ViewRenderContext";
import type { ViewSessionReader } from "@voltis/modules/View/Contracts/ViewSessionReader";
import type { ViewUrlBuilder } from "@voltis/modules/View/Contracts/ViewUrlBuilder";
import { EmbeddedContent } from "@voltis/modules/View/EmbeddedContent";
import { RenderKind } from "@voltis/modules/View/Enums/RenderKind";
import { TemplatePositionReason } from "@voltis/modules/View/Enums/TemplatePositionReason";
import { TemplatePositionError } from "@voltis/modules/View/Errors/TemplatePositionError";
import { UnrenderableValueError } from "@voltis/modules/View/Errors/UnrenderableValueError";
import { ViewKindMismatchError } from "@voltis/modules/View/Errors/ViewKindMismatchError";
import { html } from "@voltis/modules/View/Helpers/html";
import { RenderableView } from "@voltis/modules/View/RenderableView";
import { ViewRenderer } from "@voltis/modules/View/Rendering/ViewRenderer";
import { HtmlSanitiser } from "@voltis/modules/View/Sanitisation/HtmlSanitiser";
import { StyleDeclarations } from "@voltis/modules/View/StyleDeclarations";
import type { Template } from "@voltis/modules/View/Template";
import type { AttributeMap } from "@voltis/modules/View/Types/AttributeMap";
import { View } from "@voltis/modules/View/View";

/**
 * A render has a kind, a page or an email, and so has every view. The
 * renderer refuses a view of one kind in a render of the other, and an
 * email's render follows rules a page's does not: a file a view embedded
 * is written as a `cid:` address, and an address with no scheme is
 * refused, since an inbox has no page to read a path against.
 *
 * The View module knows a mail's render only by its kind, so these cases
 * use a view and a context of that kind made here, and nothing of the
 * Mail module.
 */

/** A render context of the mail kind, with nothing else to read. */
class MailKindRenderContext implements ViewRenderContext
{
    public readonly kind: RenderKind = RenderKind.Mail;

    public readonly nonce: string | null = null;

    public sessionReader(): ViewSessionReader | null
    {
        return null;
    }

    public urlBuilder(): ViewUrlBuilder | null
    {
        return null;
    }
}

/** A view of the mail kind that renders the template, or the view, it was built with. */
class MailKindView extends RenderableView<{ readonly content: Template | RenderableView<object> }>
{
    public constructor(content: Template | RenderableView<object>)
    {
        super(RenderKind.Mail, { content: content });
    }

    public render(): Template | RenderableView<object>
    {
        return this.props.content;
    }
}

/** A view of the mail kind whose one tag takes its attributes from `attributes()`. */
class MailKindLinkView extends RenderableView<{ readonly linkAttributes: AttributeMap }>
{
    public constructor(linkAttributes: AttributeMap)
    {
        super(RenderKind.Mail, { linkAttributes: linkAttributes });
    }

    public render(): Template
    {
        return html`<a ${ this.attributes(this.props.linkAttributes) }>x</a>`;
    }
}

class PagePartView extends View
{
    public render(): Template
    {
        return html`<b>page part</b>`;
    }
}

class PageHoldingView extends View<{ readonly content: RenderableView<object> }>
{
    public render(): Template
    {
        return html`<main>${ this.props.content }</main>`;
    }
}

const renderer = new ViewRenderer(new HtmlSanitiser());

/** Renders `renderable` as an email's HTML body is rendered. */
function renderInMail(renderable: RenderableView<object> | Template): string
{
    return renderer.renderWithContext(renderable, new MailKindRenderContext());
}

/** The refusal an email's render gives for `renderable`, which a case states is refused as a value that cannot be written. */
function unrenderableInMail(renderable: RenderableView<object> | Template): UnrenderableValueError
{
    return FailureCapture.thrown(() => renderInMail(renderable), UnrenderableValueError);
}

let logTransport: CapturingTransport;
let restoreLogger: () => void;

beforeEach(() =>
{
    const capture = installCapturingLogger();

    logTransport = capture.transport;
    restoreLogger = capture.restore;
});

afterEach(() =>
{
    restoreLogger();
});

describe("a view's kind", () =>
{
    test("a page's view is of the page kind and a mail's of the mail kind, and both are views the renderer renders", () =>
    {
        const pageView = new PagePartView();
        const mailView = new MailKindView(html`<p>x</p>`);

        expect(RenderableView.renderKindOf(pageView)).toBe(RenderKind.Page);
        expect(RenderableView.renderKindOf(mailView)).toBe(RenderKind.Mail);
        expect(RenderableView.isRenderableView(pageView)).toBe(true);
        expect(RenderableView.isRenderableView(mailView)).toBe(true);
    });

    test("an object shaped like a view is not one, since only the brand the base gives makes a view", () =>
    {
        expect(RenderableView.isRenderableView({ props: {}, render: () => html`<p>forged</p>` })).toBe(false);
        expect(RenderableView.isRenderableView(null)).toBe(false);
    });

    test("a view of the mail kind renders in an email's render, and a template with no view in it renders in either", () =>
    {
        expect(renderInMail(new MailKindView(html`<p>Hello</p>`))).toBe("<p>Hello</p>");
        expect(renderInMail(html`<p>${ "a & b" }</p>`)).toBe("<p>a &amp; b</p>");
        expect(renderer.render(html`<p>${ "a & b" }</p>`)).toBe("<p>a &amp; b</p>");
    });
});

describe("a view of one kind in a render of the other", () =>
{
    test("a page's view placed inside an email is refused by name, as a view whose helpers read a request", () =>
    {
        const mismatch = FailureCapture.thrown(
            () => renderInMail(new MailKindView(html`<p>${ new PagePartView() }</p>`)),
            ViewKindMismatchError
        );

        expect(mismatch.viewName).toBe("PagePartView");
        expect(mismatch.viewKind).toBe(RenderKind.Page);
        expect(mismatch.renderKind).toBe(RenderKind.Mail);
        expect(mismatch.message).toStartWith("The view 'PagePartView' cannot be rendered in an email:");
    });

    test("a page's view handed to an email's render as its whole body is refused the same way", () =>
    {
        const mismatch = FailureCapture.thrown(() => renderInMail(new PagePartView()), ViewKindMismatchError);

        expect(mismatch.viewName).toBe("PagePartView");
        expect(mismatch.renderKind).toBe(RenderKind.Mail);
    });

    test("a page's view returned from a mail view's render(), as a layout would be, is refused", () =>
    {
        const mismatch = FailureCapture.thrown(() => renderInMail(new MailKindView(new PagePartView())), ViewKindMismatchError);

        expect(mismatch.viewName).toBe("PagePartView");
        expect(mismatch.viewKind).toBe(RenderKind.Page);
    });

    test("a mail's view rendered as a page is refused by name, as a view that reads what an email's render gives it", () =>
    {
        const mismatch = FailureCapture.thrown(
            () => renderer.renderWithContext(new MailKindView(html`<p>x</p>`), { kind: RenderKind.Page, nonce: null, sessionReader: () => null, urlBuilder: () => null }),
            ViewKindMismatchError
        );

        expect(mismatch.viewName).toBe("MailKindView");
        expect(mismatch.viewKind).toBe(RenderKind.Mail);
        expect(mismatch.renderKind).toBe(RenderKind.Page);
        expect(mismatch.message).toStartWith("The mail view 'MailKindView' cannot be rendered in a page:");
    });

    test("a mail's view placed inside a page is refused, and the renderer still renders afterwards", () =>
    {
        const mismatch = FailureCapture.thrown(
            () => renderer.render(new PageHoldingView({ content: new MailKindView(html`<p>x</p>`) })),
            ViewKindMismatchError
        );

        expect(mismatch.viewName).toBe("MailKindView");
        expect(mismatch.renderKind).toBe(RenderKind.Page);
        expect(renderer.render(new PageHoldingView({ content: new PagePartView() }))).toBe("<main><b>page part</b></main>");
    });
});

describe("a style attribute in an email's render", () =>
{
    test("the declarations styles() checked are written, escaped, beside the template's own", () =>
    {
        const declarations = StyleDeclarations.fromMap({ backgroundColor: "#3b82f6", fontFamily: "\"Helvetica Neue\", Arial" });

        expect(renderInMail(html`<a style="padding: 12px 20px; ${ declarations }">x</a>`)).toBe(
            "<a style=\"padding: 12px 20px; background-color: #3b82f6; font-family: &quot;Helvetica Neue&quot;, Arial;\">x</a>"
        );
    });

    test.each([
        ["text, however harmless", "color: red"],
        ["a number", 12],
        ["an object shaped like checked declarations", { cssText: "position: fixed;" }],
    ])("%s is refused as a value in a style attribute, since only what styles() checked is written there", (_label, value) =>
    {
        const refused = FailureCapture.thrown(() => renderInMail(html`<p style="margin: 0; ${ value }">x</p>`), TemplatePositionError);

        expect(refused.reason).toBe(TemplatePositionReason.StyleAttribute);
    });

    // A mail client applies a class poorly and a custom property rarely, so
    // the refusal of a value in a style block names the one way a mail view
    // writes a value into CSS.
    test("a value in a style block is refused, and the refusal names styles() in a style attribute as the way to write it", () =>
    {
        const refused = FailureCapture.thrown(() => renderInMail(html`<style>p { color: ${ "#3b82f6" }; }</style>`), TemplatePositionError);

        expect(refused.reason).toBe(TemplatePositionReason.InsideStyle);
        expect(refused.message).toContain("in a mail view, write the value into the element's style attribute with styles().");
    });
});

describe("a file a mail view embedded, in an email's render", () =>
{
    test("it is written as a cid: address when it is the whole value of an attribute that holds an address", () =>
    {
        const embedded = EmbeddedContent.create();

        expect(renderInMail(html`<img src="${ embedded }" alt="Logo">`)).toBe(`<img src="cid:${embedded.contentId}" alt="Logo">`);
        expect(renderInMail(html`<a href="${ embedded }">Open</a>`)).toBe(`<a href="cid:${embedded.contentId}">Open</a>`);
    });

    test("beside the template's own text in the attribute it is refused, since the address would name no part of the email", () =>
    {
        const refused = unrenderableInMail(html`<img src="x${ EmbeddedContent.create() }">`);

        expect(refused.message).toStartWith("Can't write what embed() returns beside other text in 'src'");
    });

    test("beside another value in the attribute it is refused the same way", () =>
    {
        const refused = unrenderableInMail(html`<img src="${ EmbeddedContent.create() }${ "?size=2" }">`);

        expect(refused.message).toStartWith("Can't write what embed() returns beside other text in 'src'");
    });

    test("between tags it is refused, as a value that is neither text nor markup", () =>
    {
        const refused = unrenderableInMail(html`<p>${ EmbeddedContent.create() }</p>`);

        expect(refused.message).toStartWith("Can't write what embed() returns in a template");
    });

    test("in an attribute that holds no address it is refused, since only text or a number is written there", () =>
    {
        const refused = unrenderableInMail(html`<img alt="${ EmbeddedContent.create() }">`);

        expect(refused.message).toStartWith("Can't write what embed() returns in a template");
        expect(refused.message).toContain("An attribute's value takes text, a number or null.");
    });

    test("through attributes() it is refused, so the only way to write one is as an attribute's whole value in the template", () =>
    {
        const refused = unrenderableInMail(new MailKindLinkView({ href: EmbeddedContent.create() as unknown as string }));

        expect(refused.message).toStartWith("Can't write what embed() returns in MailKindLinkView.render");
    });

    test("a value that only carries the brand, with an id create() did not make, is refused and nothing of the id is written", () =>
    {
        const forged = Object.create(EmbeddedContent.prototype) as EmbeddedContent;

        Object.defineProperty(forged, Symbol.for("voltis.view.embeddedContent"), { value: true });
        Object.defineProperty(forged, "contentId", { value: "logo\" onerror=\"alert(1)@embedded" });

        const refused = unrenderableInMail(html`<img src="${ forged }">`);

        expect(refused.message).toStartWith("Can't write what embed() returns into 'src'");
        expect(refused.message).toContain("only when a mail view's embed() made it");
        expect(refused.message).not.toContain("onerror");
    });

    // Regression: the pass called a method on the value, so a plain object
    // with the brand threw a TypeError in place of the renderer's own refusal.
    test("a plain object that only carries the brand, with none of the class's methods, is refused in the renderer's own words", () =>
    {
        const plainObject = { contentId: "logo@embedded", [Symbol.for("voltis.view.embeddedContent")]: true };
        const plainWithUnsafeId = { contentId: "logo\" onerror=\"alert(1)@embedded", [Symbol.for("voltis.view.embeddedContent")]: true };
        const refused = unrenderableInMail(html`<img src="${ plainWithUnsafeId as unknown as EmbeddedContent }">`);

        expect(refused.message).toStartWith("Can't write what embed() returns into 'src'");
        expect(refused.message).not.toContain("onerror");
        // The brand and a well-shaped id are all the pass asks of a value,
        // as for one made by another copy of the framework.
        expect(renderInMail(html`<img src="${ plainObject as unknown as EmbeddedContent }">`)).toContain("cid:logo@embedded");
    });

    test("in a page's render it is refused, since a page has no parts for the address to name", () =>
    {
        const refused = FailureCapture.thrown(() => renderer.render(html`<img src="${ EmbeddedContent.create() }">`), UnrenderableValueError);

        expect(refused.message).toStartWith("Can't write what embed() returns into 'src'");
        expect(refused.message).toContain("it is written only by a mail view, in an email's render");
    });

    test("a cid: address written as text stays blocked: it is replaced and logged, as any scheme a view may not link to is", async () =>
    {
        expect(renderInMail(html`<img src="${ "cid:made-by-hand@embedded" }">`)).toBe("<img src=\"about:invalid\">");

        const warnings = await warningsCapturedBy(logTransport);

        expect(warnings).toHaveLength(1);
        expect(warnings[0]?.message).toStartWith("A URL written by a view was blocked and replaced with 'about:invalid'");
        expect(warnings[0]?.context).toMatchObject({ attribute: "src", scheme: "cid" });
    });
});

describe("an address with no scheme, in an email's render", () =>
{
    test.each([
        ["a path", "/orders/1"],
        ["an address starting //, which a browser would read as another host", "//evil.test/x"],
        ["a path with no leading slash", "orders/1"],
        ["a query alone", "?page=2"],
        ["a fragment alone", "#top"],
    ])("%s written as a link's value is refused, naming the attribute and the helpers that build a full URL", (_label, address) =>
    {
        const refused = unrenderableInMail(html`<a href="${ address }">x</a>`);

        expect(refused.message).toStartWith("Can't write a relative address into 'href' in an email");
        expect(refused.message).toContain("Build it with route(), url() or a signed route helper");
    });

    // Regression: a missing value was refused as "a relative address",
    // which named the wrong mistake and not how to leave the link out.
    test.each([
        ["null", null],
        ["undefined", undefined],
        ["empty text", ""],
        ["white space", "  "],
    ])("a link whose value is %s is refused as an empty address, saying how attributes() leaves the attribute out", (_label, address) =>
    {
        const refused = unrenderableInMail(html`<a href="${ address }">x</a>`);

        expect(refused.message).toStartWith("Can't write an empty address into 'href' in an email");
        expect(refused.message).toContain("The value is missing or empty");
        expect(refused.message).toContain("write it with attributes(), as in <a ${ this.attributes({ href: url }) }>");
        expect(refused.message).not.toContain("relative address");
    });

    test("an empty value given to attributes() is refused as an empty address, saying null leaves the attribute out", () =>
    {
        const refused = unrenderableInMail(new MailKindLinkView({ href: "" }));

        expect(refused.message).toStartWith("Can't write an empty address into 'href' in an email");
        expect(refused.message).toContain("Give null or undefined to leave the attribute out.");
    });

    test("a link that is only sometimes there is written with attributes(), which leaves out the attribute for null and writes a full URL whole", () =>
    {
        expect(renderInMail(new MailKindLinkView({ href: null }))).toBe("<a >x</a>");
        expect(renderInMail(new MailKindLinkView({ href: undefined as unknown as string }))).toBe("<a >x</a>");
        expect(renderInMail(new MailKindLinkView({ href: "https://app.example.test/orders/1" })))
            .toBe("<a  href=\"https://app.example.test/orders/1\">x</a>");
    });

    test("in a page's render an empty link is still written, since it points at the page itself", () =>
    {
        expect(renderer.render(html`<a href="${ null }">x</a>`)).toBe("<a href=\"\">x</a>");
    });

    test("a path the template starts and a value completes is refused too, since the whole value is what is judged", () =>
    {
        const refused = unrenderableInMail(html`<a href="/orders/${ 42 }">x</a>`);

        expect(refused.message).toStartWith("Can't write a relative address into 'href' in an email");
    });

    test("a path handed to attributes() is refused the same way, whatever the case of the attribute's name", () =>
    {
        const lowerCase = unrenderableInMail(new MailKindLinkView({ href: "/orders/1" }));
        const upperCase = unrenderableInMail(new MailKindLinkView({ HREF: "/orders/1" }));

        expect(lowerCase.message).toStartWith("Can't write a relative address into 'href' in an email in MailKindLinkView.render");
        expect(upperCase.message).toStartWith("Can't write a relative address into 'href' in an email");
    });

    test.each([
        ["an https address", "https://app.example.test/orders/1"],
        ["a scheme in capitals", "HTTPS://app.example.test/orders/1"],
        ["a mailto address", "mailto:help@example.test"],
        ["a tel address", "tel:+441234567890"],
    ])("%s is written, through a template's value and through attributes()", (_label, address) =>
    {
        expect(renderInMail(html`<a href="${ address }">x</a>`)).toBe(`<a href="${address}">x</a>`);
        // A set of attributes is written with a space ahead of each one.
        expect(renderInMail(new MailKindLinkView({ href: address }))).toBe(`<a  href="${address}">x</a>`);
    });

    test("a full address the template starts and a value completes is written", () =>
    {
        expect(renderInMail(html`<a href="https://app.example.test/orders/${ 42 }">x</a>`)).toBe("<a href=\"https://app.example.test/orders/42\">x</a>");
    });

    test("a path in the template's own text is the author's and is written as it stands", () =>
    {
        expect(renderInMail(html`<a href="/fixed">${ "x" }</a>`)).toBe("<a href=\"/fixed\">x</a>");
    });

    test("the same paths are still written in a page's render, where a link may be relative", () =>
    {
        expect(renderer.render(html`<a href="${ "/orders/1" }">x</a>`)).toBe("<a href=\"/orders/1\">x</a>");
        expect(renderer.render(html`<a href="${ "#top" }">x</a>`)).toBe("<a href=\"#top\">x</a>");
    });
});

describe("a scheme a view may not link to, in an email's render", () =>
{
    test.each([
        ["javascript:", "javascript:alert(1)", "javascript"],
        ["data:", "data:text/html;base64,PHA+eDwvcD4=", "data"],
        ["vbscript:", "vbscript:msgbox(1)", "vbscript"],
    ])("a %s address written as a template's value is still replaced, not thrown, and logged with its scheme alone", async (_label, address, scheme) =>
    {
        expect(renderInMail(html`<a href="${ address }">x</a>`)).toBe("<a href=\"about:invalid\">x</a>");

        const warnings = await warningsCapturedBy(logTransport);

        expect(warnings).toHaveLength(1);
        expect(warnings[0]?.context).toMatchObject({ attribute: "href", scheme: scheme });
        expect(JSON.stringify(warnings[0])).not.toContain("alert(1)");
    });

    test("a javascript: address handed to attributes() is replaced the same way, before the rule for relative addresses is reached", async () =>
    {
        expect(renderInMail(new MailKindLinkView({ href: "javascript:alert(1)" }))).toBe("<a  href=\"about:invalid\">x</a>");
        expect(await warningsCapturedBy(logTransport)).toHaveLength(1);
    });
});
