import type { Instant } from "@voltis/modules/DateTime/Instant";
import type { RouteParameterMap } from "@voltis/modules/Http/Routing/Types/RouteParameterMap";
import { MailHelperUnavailableError } from "@voltis/modules/Mail/Errors/MailHelperUnavailableError";
import type { MailEmbedOptions } from "@voltis/modules/Mail/Types/MailEmbedOptions";
import type { MailLinks } from "@voltis/modules/Mail/Rendering/MailLinks";
import { MailViewRenderContext } from "@voltis/modules/Mail/Rendering/MailViewRenderContext";
import type { EmbeddedContent } from "@voltis/modules/View/EmbeddedContent";
import { RenderKind } from "@voltis/modules/View/Enums/RenderKind";
import { RenderableView } from "@voltis/modules/View/RenderableView";
import { StyleDeclarations } from "@voltis/modules/View/StyleDeclarations";
import type { Template } from "@voltis/modules/View/Template";
import type { NoViewProps } from "@voltis/modules/View/Types/NoViewProps";
import type { StyleMap } from "@voltis/modules/View/Types/StyleMap";
import type { ViewConstructorArguments } from "@voltis/modules/View/Types/ViewConstructorArguments";

/**
 * The base of a mail view: the HTML body of an email, or a layout or a
 * piece of one.
 *
 * It is written as a page's view is, with the `html` tag, and every value
 * is escaped by the place it sits in:
 *
 *   ```ts
 *   export class WelcomeMailView extends MailView<{ readonly name: string; readonly verifyUrl: string }>
 *   {
 *       public render(): Template
 *       {
 *           return html`
 *               <h1>Welcome, ${ this.props.name }</h1>
 *               <p><a href="${ this.props.verifyUrl }">Confirm your email address</a></p>
 *           `;
 *       }
 *   }
 *   ```
 *
 * It is a class of its own, apart from a page's `View`, because an email
 * is read in an inbox and not on a page: it has no request, no session
 * and no scripts, so the helpers that read those are not here to be
 * called, and every link it builds is a full URL.
 *
 * A mail view is built with a plain `new`, never through the container,
 * so it takes no dependencies: whatever it shows arrives in its props,
 * from the mail class that returns it.
 */
export abstract class MailView<PropsType extends object = NoViewProps> extends RenderableView<PropsType>
{
    public constructor(...propsArgument: ViewConstructorArguments<PropsType>)
    {
        super(RenderKind.Mail, propsArgument[0]);
    }

    /**
     * The view's HTML: an `html` template, or another mail view, such as
     * a layout, built around this view's content.
     */
    public abstract override render(): Template | MailView<object>;

    /**
     * A link to the route registered under `name`, as a full URL on the
     * app's address:
     *
     *   ```ts
     *   html`<a href="${ this.route("orders.show", { id: this.props.orderId }) }">View your order</a>`
     *   ```
     *
     * `parameters` fills the route's path, and any left over are put in
     * the query string.
     */
    protected route(name: string, parameters?: RouteParameterMap): string
    {
        return this.linksOfRender("route").route(name, parameters);
    }

    /**
     * A link to a path within the application, as a full URL on the app's
     * address, with `query` merged into its query string.
     */
    protected url(path: string, query?: RouteParameterMap): string
    {
        return this.linksOfRender("url").url(path, query);
    }

    /**
     * A signed link to a named route, as a full URL: one that stops
     * working if any part of it is changed. For an unsubscribe link.
     */
    protected signedRoute(name: string, parameters?: RouteParameterMap): string
    {
        return this.linksOfRender("signedRoute").signedRoute(name, parameters);
    }

    /**
     * A signed link that also stops working at `expiresAt`. For a link
     * that confirms an address or resets a password.
     */
    protected temporarySignedRoute(name: string, expiresAt: Instant, parameters?: RouteParameterMap): string
    {
        return this.linksOfRender("temporarySignedRoute").temporarySignedRoute(name, expiresAt, parameters);
    }

    /**
     * CSS declarations to write into a `style` attribute, each checked,
     * for a style whose value is not fixed:
     *
     *   ```ts
     *   html`<a style="padding: 12px 20px; ${ this.styles({ backgroundColor: this.props.colour }) }">…</a>`
     *   ```
     *
     * Property names are written in camelCase. A value is text or a
     * number, and `null`, `undefined` and `false` leave a declaration
     * out. A value may call the CSS functions for colours, maths,
     * gradients, transforms, filters, shapes, grid tracks and timing, and
     * no other. A value that could end its declaration, start another, or
     * load an address is refused with `InvalidStyleDeclarationError`.
     * Fixed styles need none of this: write them in the template's own
     * text.
     */
    protected styles(styleMap: StyleMap): StyleDeclarations
    {
        return StyleDeclarations.fromMap(styleMap);
    }

    /**
     * An image, or any file, carried inside the email itself, so it
     * shows without anything being loaded from the web:
     *
     *   ```ts
     *   html`<img src="${ this.embed("public/img/logo.png") }" alt="Acme" width="120">`
     *   ```
     *
     * `path` is from the application's root folder, or absolute, and
     * the file must be inside that folder unless
     * `options.allowOutsideApplicationRoot` is `true`. The file is read
     * when the mail is sent, so on a queued mail it must be on the host
     * the queue worker runs on. What this returns is written only as the
     * whole value of an attribute that holds an address, such as `src`.
     * A file embedded more than once in one email is carried once.
     */
    protected embed(path: string, options?: MailEmbedOptions): EmbeddedContent
    {
        return this.mailRenderContext("embed").embeds.embed(path, options);
    }

    private linksOfRender(helperName: string): MailLinks
    {
        return this.mailRenderContext(helperName).links;
    }

    private mailRenderContext(helperName: string): MailViewRenderContext
    {
        const renderContext = this.renderContext(helperName);

        if (MailViewRenderContext.isMailViewRenderContext(renderContext) === false)
        {
            throw new MailHelperUnavailableError(
                helperName,
                "this mail view is not being rendered as part of a mail, so there is no mail to build a link for " +
                "or to carry a file. A mail view's helpers work only when the framework renders the view for a " +
                "mail it is sending. Do not render a mail view yourself: return it from the html() method of a " +
                "mail class, and send that mail with Mail.to(address).send(MailClass, props)."
            );
        }

        return renderContext;
    }
}
