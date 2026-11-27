/**
 * What a mail view's `embed()` returns: a file carried inside the email,
 * named by the id the email's HTML shows it by.
 *
 *   ```ts
 *   html`<img src="${ this.embed("public/img/logo.png") }" alt="Acme" width="120">`
 *   ```
 *
 * The renderer writes it as a `cid:` address, which names a part of the
 * same email, and writes that scheme for nothing else: a `cid:` address
 * from any other value stays blocked. It is written only as the whole
 * value of an attribute that holds an address, and only in an email's
 * render, since a page has no parts to name.
 *
 * Application code is given this as a type and never as a class, so the
 * only way to make one is `embed()`.
 */
export class EmbeddedContent
{
    public static readonly displayName: string = "EmbeddedContent";

    // A registry symbol, so one is recognised across copies of this
    // module, and never carried by request data.
    private static readonly BRAND: symbol = Symbol.for("voltis.view.embeddedContent");

    // A content id as `create()` makes one: a UUID, an `@` and a name,
    // as in `6ae43b28-d876-4460-8359-f3dbc49bdac5@embedded`. The id is
    // written into the HTML as a `cid:` address and into the email's
    // `Content-ID` header, so the pattern admits no quote, white space
    // or line break: a quote would end the attribute, and a line break
    // would end the header and start another.
    private static readonly CONTENT_ID_PATTERN: RegExp = /^[A-Za-z0-9-]+@[A-Za-z0-9.-]+$/;

    /** The id the embedded file is carried under, with no angle brackets. */
    public readonly contentId: string;

    private constructor(contentId: string)
    {
        this.contentId = contentId;

        Object.defineProperty(this, EmbeddedContent.BRAND, { value: true });
        Object.freeze(this);
    }

    /** The embedded content carried under a new id of its own. */
    public static create(): EmbeddedContent
    {
        return new EmbeddedContent(`${crypto.randomUUID()}@embedded`);
    }

    public static isEmbeddedContent(candidate: unknown): candidate is EmbeddedContent
    {
        return typeof candidate === "object"
            && candidate !== null
            && (candidate as Record<symbol, unknown>)[EmbeddedContent.BRAND] === true;
    }

    /**
     * Whether the id is one the renderer can write. A value that only
     * carries the brand, made some other way than `create()`, may hold
     * anything.
     */
    public hasWritableContentId(): boolean
    {
        return EmbeddedContent.holdsWritableContentId(this);
    }

    /**
     * The same check for a value known only by its brand, which may be a
     * plain object with no methods: the id is read off the value itself.
     */
    public static holdsWritableContentId(candidate: EmbeddedContent): boolean
    {
        const contentId: unknown = Reflect.get(candidate, "contentId");

        return typeof contentId === "string" && EmbeddedContent.CONTENT_ID_PATTERN.test(contentId);
    }
}
