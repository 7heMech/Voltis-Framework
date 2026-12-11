import type { ViewSessionReader } from "#voltis/modules/View/Contracts/ViewSessionReader";
import type { ViewUrlBuilder } from "#voltis/modules/View/Contracts/ViewUrlBuilder";
import { RenderKind } from "#voltis/modules/View/Enums/RenderKind";
import { JsonDataBlockError } from "#voltis/modules/View/Errors/JsonDataBlockError";
import { ViewHelperUnavailableError } from "#voltis/modules/View/Errors/ViewHelperUnavailableError";
import { HtmlEscaper } from "#voltis/modules/View/Escaping/HtmlEscaper";
import { JsonDataBlockEncoder } from "#voltis/modules/View/Escaping/JsonDataBlockEncoder";
import { CsrfTokenTags } from "#voltis/modules/View/Forms/CsrfTokenTags";
import { OldInputReader } from "#voltis/modules/View/Forms/OldInputReader";
import { RenderableView } from "#voltis/modules/View/RenderableView";
import { ViewStacks } from "#voltis/modules/View/Rendering/ViewStacks";
import { StackOutlet } from "#voltis/modules/View/StackOutlet";
import type { Template } from "#voltis/modules/View/Template";
import { TrustedHtml } from "#voltis/modules/View/TrustedHtml";
import type { LinkOptions } from "#voltis/modules/View/Types/LinkOptions";
import type { LinkParameters } from "#voltis/modules/View/Types/LinkParameters";
import type { NoViewProps } from "#voltis/modules/View/Types/NoViewProps";
import type { ViewConstructorArguments } from "#voltis/modules/View/Types/ViewConstructorArguments";

/**
 * The base of every server-rendered view: a page, a layout, or a piece of
 * one.
 *
 * A view is given its data as `props` and turns it into HTML in
 * `render()`, which returns an `html` template, or another view that
 * wraps this one's content:
 *
 *   ```ts
 *   export class CartView extends View<{ readonly cart: CartDto }>
 *   {
 *       public render(): Template
 *       {
 *           return html`<h1>${ this.props.cart.items.length } items</h1>`;
 *       }
 *   }
 *   ```
 *
 * Light logic may sit in `render()`. Anything heavier belongs in a getter
 * or a method of the view, so `render()` reads like the page.
 *
 * A view is built with a plain `new`, never through the container, so it
 * takes no dependencies: whatever it shows arrives in its props.
 */
export abstract class View<PropsType extends object = NoViewProps> extends RenderableView<PropsType>
{
    // A registry symbol, so a page's view is recognised across copies of
    // this module, where `instanceof` would not hold. A mail view does
    // not carry it.
    private static readonly BRAND: symbol = Symbol.for("voltis.view.view");

    public constructor(...propsArgument: ViewConstructorArguments<PropsType>)
    {
        super(RenderKind.Page, propsArgument[0]);

        Object.defineProperty(this, View.BRAND, { value: true });
    }

    /**
     * The view's HTML: an `html` template, or another view, such as a
     * layout, built around this view's content.
     */
    public abstract override render(): Template | View<object>;

    public static isView(candidate: unknown): candidate is View<object>
    {
        return typeof candidate === "object"
            && candidate !== null
            && (candidate as Record<symbol, unknown>)[View.BRAND] === true;
    }

    /**
     * Hand data to the page's scripts: a `<script type="application/json">`
     * block holding the data as JSON, which a script finds by its id and
     * reads with `JSON.parse()`.
     *
     *   ```ts
     *   html`${ this.jsonDataBlock("cart-data", this.props.cart) }`
     *   ```
     *
     * No value can be written into an ordinary script block, so this is
     * how a view passes data to one. Nothing in the data can end the
     * block or be read as HTML, and the browser does not run it.
     */
    protected jsonDataBlock(elementId: string, data: unknown): TrustedHtml
    {
        if (typeof elementId !== "string" || elementId === "")
        {
            throw new JsonDataBlockError("it needs the id a script will find the block by, as a string that is not empty.");
        }

        return new TrustedHtml(
            `<script type="application/json" id="${HtmlEscaper.escape(elementId)}">${JsonDataBlockEncoder.encode(data)}</script>`
        );
    }

    /**
     * What a field held when the form was last submitted, to put back in
     * the form after a submission that failed validation:
     *
     *   ```ts
     *   html`<input name="email" value="${ this.old("email") }">`
     *   ```
     *
     * `field` is a path of names joined by dots, so a field named
     * `address[city]` is read as `address.city`, and the first of a list
     * as `tags.0`. A field that was not submitted, and one that holds a
     * list or a group of fields, reads as an empty string. Password
     * fields and uploaded files are never kept, so they read as empty.
     *
     * Reads the session of the request being answered, so the response
     * is no longer one a shared cache may store.
     */
    protected old(field: string): string
    {
        return OldInputReader.textAt(this.sessionOfRender("old").oldInput(), field);
    }

    /**
     * The validation messages for one field of the form that was last
     * submitted, in the order they were raised, and empty when the field
     * has none:
     *
     *   ```ts
     *   html`${ this.errors("email").map((message) => html`<p class="error">${ message }</p>`) }`
     *   ```
     *
     * `field` is the name the messages were raised under, which for a
     * nested field is its path joined by dots.
     *
     * Reads the session of the request being answered, so the response
     * is no longer one a shared cache may store.
     */
    protected errors(field: string): readonly string[]
    {
        const messagesByField = this.sessionOfRender("errors").errors();

        return Object.hasOwn(messagesByField, field) ? messagesByField[field] ?? [] : [];
    }

    /**
     * A hidden field holding the session's CSRF token, to put inside
     * every form that changes something:
     *
     *   ```ts
     *   html`<form method="post" action="/sign-in">${ this.csrfInputField() }…</form>`
     *   ```
     *
     * The field is named `_token`. Reading the token stores the session
     * when it had none, and the response is no longer one a shared cache
     * may store.
     */
    protected csrfInputField(): TrustedHtml
    {
        return CsrfTokenTags.hiddenInputField(this.sessionOfRender("csrfInputField").csrfToken());
    }

    /**
     * A meta tag holding the session's CSRF token, for a page whose
     * scripts send requests of their own. Put it in the page's `<head>`;
     * a script reads the `csrf-token` meta tag and sends its content in
     * the `X-CSRF-Token` header.
     *
     * Reading the token stores the session when it had none, and the
     * response is no longer one a shared cache may store.
     */
    protected csrfMetaTag(): TrustedHtml
    {
        return CsrfTokenTags.metaTag(this.sessionOfRender("csrfMetaTag").csrfToken());
    }

    /**
     * A link to the route registered under `name`:
     *
     *   ```ts
     *   html`<a href="${ this.route("users.show", { id: user.id }) }">${ user.name }</a>`
     *   ```
     *
     * `parameters` fills the route's path, and any left over are put in
     * the query string. The link is a path, such as `/users/1`, so it works
     * at whatever address the browser reached the application at. It is put
     * under the path the application's address, `app.url`, holds, if any.
     * Pass `{ absolute: true }` for a full URL built on `app.url`, for a
     * link that is read away from the page, such as a canonical link or an
     * `og:url` tag.
     */
    protected route(name: string, parameters?: LinkParameters, options?: LinkOptions): string
    {
        return this.urlBuilderOfRender("route").route(name, parameters, { absolute: options?.absolute === true });
    }

    /**
     * A link to a path within the application, with `query` merged into
     * its query string:
     *
     *   ```ts
     *   html`<a href="${ this.url("/search", { page: 2 }) }">Next</a>`
     *   ```
     *
     * The link always stays on the application's own address, whatever
     * `path` holds. It is a path, as {@link route}'s is, unless
     * `{ absolute: true }` asks for a full URL built on `app.url`.
     */
    protected url(path: string, query?: LinkParameters, options?: LinkOptions): string
    {
        return this.urlBuilderOfRender("url").to(path, query, { absolute: options?.absolute === true });
    }

    /**
     * A place in the page that any view rendered in the same page can add
     * to with {@link pushTo}. A layout places it, usually once in the
     * `<head>` and once at the end of the `<body>`:
     *
     *   ```ts
     *   html`
     *       <head>
     *           <title>${ this.props.title }</title>
     *           ${ this.stack("head") }
     *       </head>`
     *   ```
     *
     * Everything pushed is written there, in the order it was pushed,
     * whether the push happens before or after this place in the page.
     * Place it between tags, and place each stack once in a page.
     */
    protected stack(name: string): StackOutlet
    {
        return new StackOutlet(ViewStacks.requireName(name, "A view"));
    }

    /**
     * Add content to a stack the page's layout placed with {@link stack},
     * from wherever this view sits in the page. It is how a component
     * brings its own stylesheet or script:
     *
     *   ```ts
     *   public render(): Template
     *   {
     *       this.pushTo("head", html`<link rel="stylesheet" href="/css/event-card.css">`);
     *
     *       return html`<article class="event-card">${ this.props.event.title }</article>`;
     *   }
     *   ```
     *
     * `content` is an `html` template, or the HTML a helper returns. It
     * is rendered as the rest of the page is: its values are escaped,
     * and a `<script>`, `<style>` or stylesheet `<link>` in it carries
     * the nonce. Content identical to something the stack already holds
     * is added once, so a component used twenty times in a page adds its
     * stylesheet once. A push to a stack that no view in the page places
     * throws `ViewStackError`, since the content would be lost.
     *
     * Usable while the view renders.
     */
    protected pushTo(name: string, content: Template | TrustedHtml): void
    {
        RenderableView.activeBindingOf(this, "pushTo").stacks.pushTo(name, content);
    }

    /**
     * The tags that load a front-end entry in the page, to put in its
     * `<head>`:
     *
     *   ```ts
     *   html`<head>${ this.assets("shared/resources/main.ts") }</head>`
     *   ```
     *
     * `entry` is the entry's path from the application's root, exactly
     * as it is written in `entries` in `vite.config.ts`. From a build,
     * the tags name the built files: the entry's stylesheets, the entry
     * itself, and a preload for each chunk it imports. In development,
     * while the Vite development server is running, they load the entry
     * from that server instead, so a change shows without a reload.
     *
     * Each tag carries the page's nonce when the content security
     * policy uses one. A file is linked once in a page however many
     * calls need it, so a layout and a view can each name an entry of
     * their own.
     *
     * Throws `AssetEntryNotFoundError` for an entry the front end does
     * not have, and `AssetManifestMissingError` when there is no build
     * and no development server. Usable while the view renders.
     */
    protected assets(entry: string): TrustedHtml
    {
        return RenderableView.activeBindingOf(this, "assets").assets.assetTags(entry);
    }

    /**
     * The session the form helpers read, taken from the render's context
     * at this call, so a view that uses none of them never reaches the
     * session.
     */
    private sessionOfRender(helperName: string): ViewSessionReader
    {
        const sessionReader = this.renderContext(helperName).sessionReader();

        if (sessionReader === null)
        {
            throw new ViewHelperUnavailableError(
                helperName,
                "it reads the session of the request a page is rendered for, and this render has no session to " +
                "read: the view was rendered with ViewRenderer.render(), not with response.view(), or it is an " +
                "error page, which never reads the session."
            );
        }

        return sessionReader;
    }

    private urlBuilderOfRender(helperName: string): ViewUrlBuilder
    {
        const urlBuilder = this.renderContext(helperName).urlBuilder();

        if (urlBuilder === null)
        {
            throw new ViewHelperUnavailableError(
                helperName,
                "this render has nothing to build URLs with: the view was rendered with ViewRenderer.render(), not " +
                "with response.view(), or the request's Context was built with no UrlGenerator."
            );
        }

        return urlBuilder;
    }
}
