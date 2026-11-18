/**
 * HTML the renderer writes as it is, without escaping. It is the only
 * value a view can hand over that is not escaped, so everything that
 * makes one says, by making it, that the HTML is safe to send: `raw()`
 * for HTML the application vouches for, and the framework's own helpers
 * for the markup they build.
 *
 * Application code is given this as a type and never as a class, so the
 * only way to make one is through those calls.
 */
export class TrustedHtml
{
    public static readonly displayName: string = "TrustedHtml";

    // A registry symbol for the reason `Template` gives: it is recognised
    // across copies of this module, and nothing read from JSON or a form
    // can carry it, so request data can never be written unescaped by
    // being shaped like this class.
    private static readonly BRAND: symbol = Symbol.for("voltis.view.trustedHtml");

    public readonly html: string;

    public constructor(html: string)
    {
        this.html = html;

        Object.defineProperty(this, TrustedHtml.BRAND, { value: true });
        Object.freeze(this);
    }

    public static isTrustedHtml(candidate: unknown): candidate is TrustedHtml
    {
        return typeof candidate === "object"
            && candidate !== null
            && (candidate as Record<symbol, unknown>)[TrustedHtml.BRAND] === true
            && typeof (candidate as { html?: unknown }).html === "string";
    }
}
