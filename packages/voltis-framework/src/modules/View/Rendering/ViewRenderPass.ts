import { readConstructorName } from "#voltis/modules/ExceptionHandling/readConstructorName";
import { log } from "#voltis/modules/Logging/Helpers/log";
import type { AssetTagRenderer } from "#voltis/modules/View/Assets/AssetTagRenderer";
import { PageAssetLinks } from "#voltis/modules/View/Assets/PageAssetLinks";
import { AttributeSet } from "#voltis/modules/View/AttributeSet";
import { EmbeddedContent } from "#voltis/modules/View/EmbeddedContent";
import type { ViewAssetWriter } from "#voltis/modules/View/Contracts/ViewAssetWriter";
import type { ViewRenderContext } from "#voltis/modules/View/Contracts/ViewRenderContext";
import type { ViewStackWriter } from "#voltis/modules/View/Contracts/ViewStackWriter";
import { RenderKind } from "#voltis/modules/View/Enums/RenderKind";
import { SlotPosition } from "#voltis/modules/View/Enums/SlotPosition";
import { TemplatePositionReason } from "#voltis/modules/View/Enums/TemplatePositionReason";
import { ViewStackReason } from "#voltis/modules/View/Enums/ViewStackReason";
import { InvalidRenderableError } from "#voltis/modules/View/Errors/InvalidRenderableError";
import { InvalidRenderResultError } from "#voltis/modules/View/Errors/InvalidRenderResultError";
import { TemplatePositionError } from "#voltis/modules/View/Errors/TemplatePositionError";
import { UnrenderableValueError } from "#voltis/modules/View/Errors/UnrenderableValueError";
import { ViewHelperUnavailableError } from "#voltis/modules/View/Errors/ViewHelperUnavailableError";
import { ViewKindMismatchError } from "#voltis/modules/View/Errors/ViewKindMismatchError";
import { ViewNestingError } from "#voltis/modules/View/Errors/ViewNestingError";
import { ViewStackError } from "#voltis/modules/View/Errors/ViewStackError";
import { TrustedHtmlSource } from "#voltis/modules/View/Enums/TrustedHtmlSource";
import { HtmlEscaper } from "#voltis/modules/View/Escaping/HtmlEscaper";
import { UrlSchemeGuard } from "#voltis/modules/View/Escaping/UrlSchemeGuard";
import { RenderableView } from "#voltis/modules/View/RenderableView";
import { MarkupContexts } from "#voltis/modules/View/Rendering/MarkupContexts";
import type { ViewRenderer } from "#voltis/modules/View/Rendering/ViewRenderer";
import { ViewStacks } from "#voltis/modules/View/Rendering/ViewStacks";
import type { HtmlSanitiser } from "#voltis/modules/View/Sanitisation/HtmlSanitiser";
import { StackOutlet } from "#voltis/modules/View/StackOutlet";
import { StyleDeclarations } from "#voltis/modules/View/StyleDeclarations";
import { Template } from "#voltis/modules/View/Template";
import { TrustedHtml } from "#voltis/modules/View/TrustedHtml";
import type { TemplateOperation, UrlValuePart } from "#voltis/modules/View/Types/CompiledTemplate";
import type { MarkupContext } from "#voltis/modules/View/Types/MarkupContext";
import type { UrlSchemeVerdict } from "#voltis/modules/View/Types/UrlSchemeVerdict";
import type { ViewRenderBinding } from "#voltis/modules/View/Types/ViewRenderBinding";

/**
 * One render of a view or a template to a string.
 *
 * It walks what it is given: a view is asked for its template, a
 * template's compiled steps are followed in order, and each value is
 * written by the position the compiler found it in. It holds the state of
 * that one walk, the HTML written so far and the views it is inside, so a
 * renderer starts a new pass for every render.
 *
 * Values are written by these rules, and nothing else is written at all:
 *
 * - **Between tags:** text is escaped; a number is written as it is; a
 *   template or a view is rendered in place, compiled for the place it
 *   sits in; trusted HTML is written unescaped, except HTML from
 *   `sanitise()` inside SVG or MathML, which is refused; an array has
 *   each item written in turn; `null`, `undefined` and `false` write
 *   nothing.
 * - **In a `<title>`, a `<textarea>` or a quoted attribute:** text and
 *   numbers only, escaped.
 * - **In a quoted URL attribute:** the whole value is put together first
 *   and checked as one URL; a URL whose scheme is not allowed is replaced
 *   and logged.
 * - **Between a tag's attributes:** a set of attributes made by a view's
 *   `attributes()`, each value escaped, and a URL among them checked as
 *   one in a template is; `null`, `undefined` and `false` write nothing.
 *
 * A stack is the one thing written out of order. A view's `stack()`,
 * placed between tags, reserves a part of the output, and what views
 * push to that stack with `pushTo()` is rendered as it is pushed and
 * written into the reserved part when the whole page has rendered. So a
 * view deep in a page's body can add a stylesheet to the `<head>` its
 * layout wrote before the view ran.
 */
export class ViewRenderPass implements ViewStackWriter, ViewAssetWriter
{
    // Far deeper than a page's layouts and components go, and far short
    // of the call stack's limit, so a view that returns itself is reported
    // by name and not as a stack overflow.
    private static readonly MAXIMUM_NESTING_DEPTH: number = 200;

    // What a blocked URL is written as: a URL every browser treats as an
    // error page, so the link or form goes nowhere.
    /** How a template leaves out a URL attribute whose value may be missing, for the refusal of an empty one. */
    private static readonly LEAVE_OUT_A_WRITTEN_URL_ATTRIBUTE: string =
        "To leave the attribute out when there is no address, write it with attributes(), as in " +
        "<a ${ this.attributes({ href: url }) }>, which writes nothing for null or undefined.";

    /** How a value given to `attributes()` leaves its attribute out, for the refusal of an empty one. */
    private static readonly LEAVE_OUT_A_URL_FROM_ATTRIBUTES: string =
        "Give null or undefined to leave the attribute out.";

    private static readonly BLOCKED_URL_REPLACEMENT: string = "about:invalid";

    private static readonly TEMPLATE_ORIGIN: string = "a template";

    private static readonly ATTRIBUTE_EXPECTATION: string = "An attribute's value takes text, a number or null.";

    private static readonly PLAIN_TEXT_EXPECTATION: string =
        "A <title> and a <textarea> hold text, so a value in one takes text, a number or null.";

    private static readonly ATTRIBUTE_SET_EXPECTATION: string =
        "An attribute in attributes() takes text, a number, true for an attribute with no value, or null.";

    private readonly renderer: ViewRenderer;
    private readonly binding: ViewRenderBinding;
    private readonly stacks: ViewStacks = new ViewStacks();
    private readonly assetTagRenderer: AssetTagRenderer | null;
    // The front-end files this page links so far, so a file two
    // assets() calls both need is linked once.
    private readonly assetLinks: PageAssetLinks = new PageAssetLinks();
    // The parts of the output being written: the page's own, or, while
    // content pushed to a stack is rendered, that content's.
    private writtenParts: string[] = [];
    private readonly viewNames: string[] = [];
    private nestingDepth: number = 0;
    // How many pushes are being rendered, one inside another. Above zero,
    // `writtenParts` is pushed content and not the page.
    private pushedContentDepth: number = 0;

    /**
     * `assetTagRenderer` writes the tags of the application's front
     * end, and is `null` for a renderer built without one, whose views
     * cannot call `assets()`.
     */
    public constructor(
        renderer: ViewRenderer,
        renderContext: ViewRenderContext,
        sanitiser: HtmlSanitiser,
        assetTagRenderer: AssetTagRenderer | null
    )
    {
        this.renderer = renderer;
        this.assetTagRenderer = assetTagRenderer;
        this.binding = { context: renderContext, sanitiser: sanitiser, stacks: this, assets: this };
    }

    public render(renderable: RenderableView<object> | Template): string
    {
        // Typed as a view or a template, but read as unknown: a caller in
        // plain JavaScript, or past a cast, can hand over anything.
        const givenToRender: unknown = renderable;

        if (RenderableView.isRenderableView(givenToRender) === false && Template.isTemplate(givenToRender) === false)
        {
            throw new InvalidRenderableError(givenToRender);
        }

        this.renderNested(renderable, MarkupContexts.PAGE);
        this.stacks.fill(this.writtenParts);

        return this.writtenParts.join("");
    }

    /**
     * Render `content` now, with this pass's context, and keep the
     * result for the stack named `stackName`. It is rendered apart from
     * the page, into parts of its own, so nothing of it lands where the
     * pushing view sits.
     */
    public pushTo(stackName: unknown, content: unknown): void
    {
        const origin = this.describeOrigin();
        const name = ViewStacks.requireName(stackName, origin);

        if (Template.isTemplate(content) === false && TrustedHtml.isTrustedHtml(content) === false)
        {
            throw new ViewStackError(ViewStackReason.InvalidContent, name, origin);
        }

        const pageParts = this.writtenParts;

        this.writtenParts = [];
        this.pushedContentDepth += 1;

        try
        {
            if (TrustedHtml.isTrustedHtml(content))
            {
                this.writtenParts.push(content.html);
            }
            else
            {
                this.renderNested(content, MarkupContexts.PAGE);
            }

            this.stacks.add(name, this.writtenParts.join(""), origin);
        }
        finally
        {
            this.writtenParts = pageParts;
            this.pushedContentDepth -= 1;
        }
    }

    /**
     * The tags that load `entry` in this page, with this render's
     * nonce, leaving out any file an earlier call already linked. The
     * nonce is read here, which is what makes the request's nonce when
     * nothing has yet.
     */
    public assetTags(entry: unknown): TrustedHtml
    {
        if (this.assetTagRenderer === null)
        {
            throw new ViewHelperUnavailableError(
                "assets",
                "this ViewRenderer was built by hand, with no front end to read. The renderer the framework " +
                "registers always has one: render with response.view(), or with a ViewRenderer injected from " +
                "the container."
            );
        }

        return this.assetTagRenderer.tagsFor(entry, this.binding.context.nonce, this.assetLinks);
    }

    /** Render a view or a template, compiled for `context`, the place it is written in. */
    private renderNested(renderable: RenderableView<object> | Template, context: MarkupContext): void
    {
        this.nestingDepth += 1;

        if (this.nestingDepth > ViewRenderPass.MAXIMUM_NESTING_DEPTH)
        {
            throw new ViewNestingError(this.describeOrigin(), ViewRenderPass.MAXIMUM_NESTING_DEPTH);
        }

        if (RenderableView.isRenderableView(renderable))
        {
            this.renderView(renderable, context);
        }
        else
        {
            this.renderTemplate(renderable, context);
        }

        this.nestingDepth -= 1;
    }

    private renderView(view: RenderableView<object>, context: MarkupContext): void
    {
        const viewName = readConstructorName(view.constructor);
        const viewKind = RenderableView.renderKindOf(view);

        if (viewKind !== this.binding.context.kind)
        {
            throw new ViewKindMismatchError(viewName, viewKind, this.binding.context.kind);
        }

        this.viewNames.push(viewName);

        try
        {
            // Typed as a template or a view, but read as unknown: a view
            // written in plain JavaScript, or past a cast, can return
            // anything, and it is named here, where the view is known.
            const renderResult: unknown = RenderableView.renderWithBinding(view, this.binding);

            if (Template.isTemplate(renderResult) || RenderableView.isRenderableView(renderResult))
            {
                this.renderNested(renderResult, context);
            }
            else
            {
                throw new InvalidRenderResultError(viewName, renderResult);
            }
        }
        finally
        {
            this.viewNames.pop();
        }
    }

    private renderTemplate(template: Template, context: MarkupContext): void
    {
        const compiledTemplate = this.renderer.compiledTemplateOf(template, this.describeOrigin(), context);

        for (const operation of compiledTemplate.operations)
        {
            this.runOperation(operation, template);
        }
    }

    private runOperation(operation: TemplateOperation, template: Template): void
    {
        if (operation.kind === "static")
        {
            this.writtenParts.push(operation.text);
        }
        else if (operation.kind === "nonce")
        {
            this.writeNonceAttribute();
        }
        else if (operation.kind === "url-value")
        {
            this.writeUrlValue(operation.attributeName, operation.parts, operation.nearbyText, template);
        }
        else if (operation.position === SlotPosition.Text)
        {
            this.writeTextValue(template.values[operation.slotIndex], operation.nearbyText, operation.context);
        }
        else if (operation.position === SlotPosition.PlainText)
        {
            this.writtenParts.push(HtmlEscaper.escape(this.textOf(
                template.values[operation.slotIndex],
                operation.nearbyText,
                ViewRenderPass.PLAIN_TEXT_EXPECTATION
            )));
        }
        else if (operation.position === SlotPosition.StyleAttributeValue)
        {
            this.writeStyleValue(template.values[operation.slotIndex], operation.nearbyText);
        }
        else if (operation.position === SlotPosition.AttributeValue)
        {
            this.writtenParts.push(HtmlEscaper.escape(this.textOf(
                template.values[operation.slotIndex],
                operation.nearbyText,
                ViewRenderPass.ATTRIBUTE_EXPECTATION
            )));
        }
        else
        {
            this.writeTagAttributes(template.values[operation.slotIndex], operation.nearbyText);
        }
    }

    /**
     * Write a value into a quoted `style` attribute. The browser or mail
     * client reads that attribute as CSS, so escaping does not make a
     * value safe there: only the declarations `styles()` checked are
     * written, and anything else is refused as a value in that place
     * always was.
     */
    private writeStyleValue(value: unknown, nearbyText: string): void
    {
        this.refuseStackPlacedOutsideTags(value);

        if (value === null || value === undefined || value === false)
        {
            return;
        }

        if (StyleDeclarations.isStyleDeclarations(value) === false)
        {
            throw new TemplatePositionError(TemplatePositionReason.StyleAttribute, this.describeOrigin(), nearbyText);
        }

        this.writtenParts.push(HtmlEscaper.escape(value.cssText));
    }

    /**
     * In an email an empty address is a link that goes nowhere, and it
     * is most often a value that is missing (`null`, `undefined` or empty
     * text) rather than one meant to be empty. So it is refused with its
     * own message, saying how to leave the attribute out, before the rule
     * for a relative address would refuse it as a path. A page's empty
     * link points at the page itself, so nothing is refused there.
     */
    private refuseEmptyUrlInMail(writtenValue: string, attributeName: string, nearbyText: string, howToLeaveItOut: string): void
    {
        if (writtenValue.trim() !== "" || this.binding.context.kind !== RenderKind.Mail)
        {
            return;
        }

        throw new UnrenderableValueError(
            `Can't write an empty address into '${attributeName}' in an email`,
            `The value is missing or empty, and an empty address in an email is a link that goes nowhere. ${howToLeaveItOut}`,
            this.describeOrigin(),
            nearbyText
        );
    }

    /**
     * In an email a link has no page to be read against, so a URL with
     * no scheme, such as a path, can never work. It is refused where it
     * is written, never sent as a link that goes nowhere. A page's link
     * may be relative, so nothing is refused there.
     */
    private refuseRelativeUrlInMail(hasScheme: boolean, attributeName: string, nearbyText: string): void
    {
        if (hasScheme || this.binding.context.kind !== RenderKind.Mail)
        {
            return;
        }

        throw new UnrenderableValueError(
            `Can't write a relative address into '${attributeName}' in an email`,
            "An inbox has no page to read a path against, so every address in an email is a full URL. Build it with " +
                "route(), url() or a signed route helper, which return one.",
            this.describeOrigin(),
            nearbyText
        );
    }

    private writeNonceAttribute(): void
    {
        const nonce = this.binding.context.nonce;

        if (nonce !== null)
        {
            this.writtenParts.push(` nonce="${HtmlEscaper.escape(nonce)}"`);
        }
    }

    private writeTextValue(value: unknown, nearbyText: string, context: MarkupContext, arrayDepth: number = 0): void
    {
        if (value === null || value === undefined || value === false)
        {
            return;
        }

        if (typeof value === "string")
        {
            this.writtenParts.push(HtmlEscaper.escape(value));
        }
        else if (typeof value === "number" || typeof value === "bigint")
        {
            this.writtenParts.push(String(value));
        }
        else if (Array.isArray(value))
        {
            // An array that holds itself would otherwise be followed
            // until the call stack ran out.
            if (arrayDepth >= ViewRenderPass.MAXIMUM_NESTING_DEPTH)
            {
                throw new ViewNestingError(this.describeOrigin(), ViewRenderPass.MAXIMUM_NESTING_DEPTH);
            }

            for (const item of value)
            {
                this.writeTextValue(item, nearbyText, context, arrayDepth + 1);
            }
        }
        else if (TrustedHtml.isTrustedHtml(value))
        {
            this.writeTrustedHtml(value, nearbyText, context);
        }
        else if (Template.isTemplate(value) || RenderableView.isRenderableView(value))
        {
            this.renderNested(value, context);
        }
        else if (StackOutlet.isStackOutlet(value))
        {
            this.placeStack(value, context);
        }
        else
        {
            throw this.unrenderable(
                value,
                nearbyText,
                "Expected text, a number, an html template, a View, an array of these, raw() or null."
            );
        }
    }

    /**
     * Write trusted HTML as it is. HTML from `sanitise()` was cleaned as
     * HTML at a page's own level, and inside SVG or MathML a browser
     * reads tags by other rules: a `<p>` there closes the SVG around it,
     * so the HTML could change how the rest of the template is read. It
     * is refused there.
     */
    private writeTrustedHtml(trustedHtml: TrustedHtml, nearbyText: string, context: MarkupContext): void
    {
        if (trustedHtml.source === TrustedHtmlSource.Sanitised && MarkupContexts.isInsideForeignContent(context))
        {
            throw new UnrenderableValueError(
                "Can't write HTML from sanitise() inside SVG or MathML",
                "It was cleaned as HTML, and a browser reads tags there by other rules. Write it outside the <svg> " +
                    "or <math>.",
                this.describeOrigin(),
                nearbyText
            );
        }

        this.writtenParts.push(trustedHtml.html);
    }

    /**
     * Reserve the next part of the page's output for a stack, to be
     * filled when the page has rendered. A stack placed inside content
     * that is itself being pushed has no place in the page, so it is
     * refused, and so is one inside SVG, MathML or a `<noscript>`, since
     * what is pushed is rendered for a page's own level.
     */
    private placeStack(stackOutlet: StackOutlet, context: MarkupContext): void
    {
        const origin = this.describeOrigin();
        const name = ViewStacks.requireName(stackOutlet.name, origin);

        if (this.pushedContentDepth > 0)
        {
            throw new ViewStackError(ViewStackReason.PlacedInPushedContent, name, origin);
        }

        if (MarkupContexts.isPage(context) === false)
        {
            throw new ViewStackError(ViewStackReason.PlacedInsideSvgMathOrNoscript, name, origin);
        }

        this.stacks.place(name, this.writtenParts.length, origin);
        this.writtenParts.push("");
    }

    /**
     * Refuse a stack placed anywhere but between tags. A stack is written
     * only there, by {@link placeStack}, where the page has room for
     * whatever is pushed to it. The writers of every other place a value
     * can sit call this first: the text of an attribute, a `<title>` or a
     * `<textarea>`, the space between a tag's attributes, and a value of
     * `attributes()`.
     */
    private refuseStackPlacedOutsideTags(value: unknown): void
    {
        if (StackOutlet.isStackOutlet(value))
        {
            throw new ViewStackError(ViewStackReason.NotBetweenTags, value.name, this.describeOrigin());
        }
    }

    /**
     * The text of one value written where the browser reads text and no
     * tags: a quoted attribute, a `<title>`, a `<textarea>`. Not yet
     * escaped. A template, a view and trusted HTML are refused here, since
     * their markup would be written into that text. `expectation` says
     * what the place takes, for the refusal.
     */
    private textOf(value: unknown, nearbyText: string, expectation: string): string
    {
        this.refuseStackPlacedOutsideTags(value);

        if (value === null || value === undefined || value === false)
        {
            return "";
        }

        if (typeof value === "string")
        {
            return value;
        }

        if (typeof value === "number" || typeof value === "bigint")
        {
            return String(value);
        }

        throw this.unrenderable(value, nearbyText, expectation);
    }

    /**
     * Write the whole value of a quoted URL attribute. The URL the browser
     * will read is the template's own text and the values together, so it
     * is put together first, as it will be written, and its scheme judged
     * once: two values side by side cannot spell a scheme between them.
     */
    private writeUrlValue(
        attributeName: string,
        parts: readonly UrlValuePart[],
        nearbyText: string,
        template: Template
    ): void
    {
        if (this.writeEmbeddedContent(attributeName, parts, nearbyText, template))
        {
            return;
        }

        let escapedUrl = "";

        for (const part of parts)
        {
            if (part.kind === "static")
            {
                escapedUrl += part.text;
            }
            else
            {
                const valueText = this.textOf(
                    template.values[part.slotIndex],
                    nearbyText,
                    ViewRenderPass.ATTRIBUTE_EXPECTATION
                );

                escapedUrl += HtmlEscaper.escape(valueText);
            }
        }

        // The check reads the value as it will be written, and decodes it
        // as the browser will: a character reference in the template's
        // own text, or one a value completes, counts as its character.
        const verdict = UrlSchemeGuard.judgeWrittenValue(escapedUrl);

        if (verdict.outcome === "allowed")
        {
            this.refuseEmptyUrlInMail(escapedUrl, attributeName, nearbyText, ViewRenderPass.LEAVE_OUT_A_WRITTEN_URL_ATTRIBUTE);
            this.refuseRelativeUrlInMail(UrlSchemeGuard.writtenValueHasScheme(escapedUrl), attributeName, nearbyText);
            this.writtenParts.push(escapedUrl);
            return;
        }

        this.writtenParts.push(ViewRenderPass.BLOCKED_URL_REPLACEMENT);
        this.reportBlockedUrl(attributeName, verdict);
    }

    /**
     * Write a file a mail view embedded as the `cid:` address that names
     * it inside the email, and answer whether one was written. That
     * scheme is written for this one kind of value alone, and only when
     * it is the attribute's whole value: beside any other text the
     * address would name no part of the email. A page has no parts to
     * name, so one is refused there.
     */
    private writeEmbeddedContent(
        attributeName: string,
        parts: readonly UrlValuePart[],
        nearbyText: string,
        template: Template
    ): boolean
    {
        const slotParts = parts.filter((part) => part.kind === "slot");
        const embeddedContent = slotParts
            .map((part) => template.values[part.slotIndex])
            .find((value) => EmbeddedContent.isEmbeddedContent(value));

        if (embeddedContent === undefined)
        {
            return false;
        }

        const isWholeValue = slotParts.length === 1
            && parts.every((part) => part.kind === "slot" || part.text === "");

        if (isWholeValue === false)
        {
            throw new UnrenderableValueError(
                `Can't write what embed() returns beside other text in '${attributeName}'`,
                "It names a file carried inside the email, so it must be the attribute's whole value, as in " +
                    "src=\"${ this.embed(path) }\".",
                this.describeOrigin(),
                nearbyText
            );
        }

        if (this.binding.context.kind !== RenderKind.Mail || EmbeddedContent.holdsWritableContentId(embeddedContent) === false)
        {
            throw new UnrenderableValueError(
                `Can't write what embed() returns into '${attributeName}'`,
                "It names a file carried inside an email, so it is written only by a mail view, in an email's render, " +
                    "and only when a mail view's embed() made it.",
                this.describeOrigin(),
                nearbyText
            );
        }

        this.writtenParts.push(`cid:${HtmlEscaper.escape(embeddedContent.contentId)}`);

        return true;
    }

    private reportBlockedUrl(attributeName: string, verdict: Exclude<UrlSchemeVerdict, { outcome: "allowed" }>): void
    {
        if (verdict.outcome === "unreadable")
        {
            log().channel("View").warn(
                `A URL written by a view was blocked and replaced with '${ViewRenderPass.BLOCKED_URL_REPLACEMENT}': ` +
                "what stands before its first ':' holds a character reference this check does not know, so the scheme " +
                "the browser would read cannot be told. Write the character itself in the template.",
                {
                    view: this.describeOrigin(),
                    attribute: attributeName,
                }
            );

            return;
        }

        // The URL itself is left out of the record: it is whatever a
        // visitor supplied. The scheme is safe to record, since only
        // letters, digits, "+", "." and "-" can be read as one.
        log().channel("View").warn(
            `A URL written by a view was blocked and replaced with '${ViewRenderPass.BLOCKED_URL_REPLACEMENT}': ` +
            "its scheme is not one a page may link to (http, https, mailto, tel, or a relative URL).",
            {
                view: this.describeOrigin(),
                attribute: attributeName,
                scheme: verdict.scheme.slice(0, 32),
            }
        );
    }

    private writeTagAttributes(value: unknown, nearbyText: string): void
    {
        this.refuseStackPlacedOutsideTags(value);

        if (value === null || value === undefined || value === false)
        {
            return;
        }

        if (AttributeSet.isAttributeSet(value) === false)
        {
            throw this.unrenderable(
                value,
                nearbyText,
                "A ${…} between a tag's attributes takes what attributes() returns, or null, and nothing else."
            );
        }

        for (const attribute of value.entries)
        {
            this.writeAttribute(attribute.name, attribute.value, nearbyText);
        }
    }

    /**
     * Write one attribute of a set, with a space before it so it never
     * runs into what the template wrote ahead of it.
     */
    private writeAttribute(name: string, value: unknown, nearbyText: string): void
    {
        this.refuseStackPlacedOutsideTags(value);

        if (value === null || value === undefined || value === false)
        {
            return;
        }

        if (value === true)
        {
            this.writtenParts.push(` ${name}`);
            return;
        }

        if (typeof value !== "string" && typeof value !== "number" && typeof value !== "bigint")
        {
            throw this.unrenderable(value, nearbyText, ViewRenderPass.ATTRIBUTE_SET_EXPECTATION);
        }

        const valueText = String(value);
        const lowerCaseName = name.toLowerCase();

        if (UrlSchemeGuard.isUrlAttribute(lowerCaseName))
        {
            // The value is written escaped, so what the browser decodes is
            // the value itself.
            const verdict = UrlSchemeGuard.judge(valueText);

            if (verdict.outcome !== "allowed")
            {
                this.writtenParts.push(` ${name}="${ViewRenderPass.BLOCKED_URL_REPLACEMENT}"`);
                this.reportBlockedUrl(lowerCaseName, verdict);
                return;
            }

            this.refuseEmptyUrlInMail(valueText, lowerCaseName, nearbyText, ViewRenderPass.LEAVE_OUT_A_URL_FROM_ATTRIBUTES);
            this.refuseRelativeUrlInMail(UrlSchemeGuard.hasScheme(valueText), lowerCaseName, nearbyText);
        }

        this.writtenParts.push(` ${name}="${HtmlEscaper.escape(valueText)}"`);
    }

    /**
     * The error for a value that cannot be written where it sits.
     * `expectation` says what that place takes; a function and a Promise
     * get advice of their own, since each is one particular mistake.
     */
    private unrenderable(value: unknown, nearbyText: string, expectation: string): UnrenderableValueError
    {
        const origin = this.describeOrigin();

        if (typeof value === "function")
        {
            return new UnrenderableValueError("Got a function", "Did you forget to call it?", origin, nearbyText);
        }

        if (typeof value === "object" && value !== null && typeof (value as { then?: unknown }).then === "function")
        {
            return new UnrenderableValueError(
                "Got a Promise",
                "Load the data before rendering, and pass it to the view as a prop.",
                origin,
                nearbyText
            );
        }

        if (value === true)
        {
            return new UnrenderableValueError(
                "Got true",
                `${expectation} A condition must choose between its content and null, as in \`condition ? content : null\`.`,
                origin,
                nearbyText
            );
        }

        return new UnrenderableValueError(this.describeRefusedValue(value), expectation, origin, nearbyText);
    }

    /**
     * What a refused value was, for the start of its message. Something
     * the renderer writes between tags is named, since there it was
     * refused for where it sits, not for what it is.
     */
    private describeRefusedValue(value: unknown): string
    {
        if (Template.isTemplate(value))
        {
            return "Can't write an html template";
        }
        else if (RenderableView.isRenderableView(value))
        {
            return "Can't write a view";
        }
        else if (TrustedHtml.isTrustedHtml(value))
        {
            return "Can't write raw() HTML";
        }
        else if (Array.isArray(value))
        {
            return "Can't write an array";
        }
        else if (AttributeSet.isAttributeSet(value))
        {
            return "Can't write a set of attributes";
        }
        else if (EmbeddedContent.isEmbeddedContent(value))
        {
            return "Can't write what embed() returns";
        }
        else if (typeof value === "object")
        {
            return "Can't render an object";
        }

        return `Can't render a ${typeof value}`;
    }

    private describeOrigin(): string
    {
        const viewName = this.viewNames.at(-1);

        return viewName === undefined ? ViewRenderPass.TEMPLATE_ORIGIN : `${viewName}.render`;
    }
}
