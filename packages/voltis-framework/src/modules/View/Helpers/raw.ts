import { InvalidRawHtmlError } from "#voltis/modules/View/Errors/InvalidRawHtmlError";
import { TrustedHtml } from "#voltis/modules/View/TrustedHtml";

/**
 * Marks a string as HTML to write exactly as it is, with no escaping:
 *
 *   ```ts
 *   html`<article>${ raw(this.props.post.renderedMarkdown) }</article>`
 *   ```
 *
 * It is the one way to send HTML a view did not write itself, so every
 * use is a statement that the HTML is safe, and a search for `raw(`
 * finds each of them. It never cleans what it is given: HTML a visitor
 * wrote must never be passed to it.
 */
export function raw(trustedHtml: string): TrustedHtml
{
    if (typeof trustedHtml !== "string")
    {
        throw new InvalidRawHtmlError(trustedHtml === null ? "null" : typeof trustedHtml);
    }

    return new TrustedHtml(trustedHtml);
}
