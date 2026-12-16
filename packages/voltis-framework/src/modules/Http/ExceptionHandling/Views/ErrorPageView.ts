import type { ErrorViewProps } from "#voltis/modules/Http/ExceptionHandling/Types/ErrorViewProps";
import { html } from "#voltis/modules/View/Helpers/html";
import type { Template } from "#voltis/modules/View/Template";
import { View } from "#voltis/modules/View/View";

/**
 * The framework's built-in HTML error page: a card holding the status,
 * a message, for a failed validation the messages of each field, and
 * the request's id when the request has one. It stands alone, with a
 * small inline style and nothing loaded from elsewhere.
 *
 * It never shows a stack trace or any detail of the failure. The
 * message and the field names come from the request, so every value is
 * written through a template, which escapes it.
 *
 * The style names no colour of its own. The page is drawn in the
 * browser's own background and text colours (the CSS system colours
 * `Canvas` and `CanvasText`), light or dark as the visitor's device is
 * set, with the secondary text, the card's border and the shade behind
 * the card each a mix of the two, so it sits beside any application's
 * design. A browser too old to mix colours draws a plain page: the
 * secondary text in the text colour, and the card with a grey border
 * on an unshaded background.
 */
export class ErrorPageView extends View<ErrorViewProps>
{
    public static readonly displayName: string = "ErrorPageView";

    public render(): Template
    {
        return html`<!doctype html>
            <html lang="en">
                <head>
                    <meta charset="utf-8">
                    <meta name="viewport" content="width=device-width, initial-scale=1">
                    <title>${ this.props.status }</title>
                    <style>
                        :root {
                            color-scheme: light dark;
                        }

                        body {
                            margin: 0;
                            min-height: 100vh;
                            min-height: 100dvh;
                            display: grid;
                            place-items: center;
                            font: 1rem/1.5 system-ui, -apple-system, Segoe UI, Roboto, sans-serif;
                            background: Canvas;
                            background: color-mix(in srgb, CanvasText 4%, Canvas);
                            color: CanvasText;
                        }

                        main {
                            box-sizing: border-box;
                            width: calc(100% - 2rem);
                            max-width: 30rem;
                            margin: 1rem;
                            padding: 2.25rem 2.5rem;
                            border: 1px solid GrayText;
                            border-color: color-mix(in srgb, CanvasText 14%, Canvas);
                            border-radius: 0.75rem;
                            background: Canvas;
                            overflow-wrap: anywhere;
                        }

                        h1 {
                            margin: 0;
                            font-size: 3.5rem;
                            font-weight: 600;
                            line-height: 1;
                            letter-spacing: -0.03em;
                            font-variant-numeric: tabular-nums;
                        }

                        p {
                            margin: 0.75rem 0 0;
                            font-size: 1.125rem;
                            color: color-mix(in srgb, CanvasText 62%, Canvas);
                        }

                        ul {
                            margin: 1.25rem 0 0;
                            padding: 0;
                            list-style: none;
                            color: color-mix(in srgb, CanvasText 62%, Canvas);
                        }

                        li + li {
                            margin-top: 0.375rem;
                        }

                        strong {
                            font-weight: 600;
                            color: CanvasText;
                        }

                        footer {
                            margin-top: 1.75rem;
                            padding-top: 1rem;
                            border-top: 1px solid GrayText;
                            border-color: color-mix(in srgb, CanvasText 14%, Canvas);
                            font-size: 0.8125rem;
                            color: color-mix(in srgb, CanvasText 62%, Canvas);
                        }

                        code {
                            font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
                        }

                        @media (prefers-color-scheme: dark) {
                            body {
                                background: Canvas;
                            }

                            main {
                                background: color-mix(in srgb, CanvasText 5%, Canvas);
                            }
                        }

                        @media (max-width: 30rem) {
                            main {
                                padding: 1.75rem 1.5rem;
                            }
                        }
                    </style>
                </head>
                <body>
                    <main>
                        <h1>${ this.props.status }</h1>
                        <p>${ this.props.message }</p>
                        ${ this.fieldList() }
                        ${ this.requestReference() }
                    </main>
                </body>
            </html>`;
    }

    /**
     * The list of fields with their messages, or nothing when no field
     * has any.
     */
    private fieldList(): Template | null
    {
        // Object.keys yields only the object's own keys, so a field named
        // `__proto__` or `constructor` is a label like any other.
        const fieldNames = Object.keys(this.props.fieldErrors);

        if (fieldNames.length === 0)
        {
            return null;
        }

        return html`<ul>${ fieldNames.map((fieldName) => this.fieldItem(fieldName)) }</ul>`;
    }

    private fieldItem(fieldName: string): Template
    {
        const messages = this.props.fieldErrors[fieldName] ?? [];

        return html`<li><strong>${ fieldName }</strong>: ${ messages.join(", ") }</li>`;
    }

    /**
     * The request's id, for a visitor to quote when reporting the
     * failure, or nothing when the request has none.
     */
    private requestReference(): Template | null
    {
        if (this.props.requestId === null)
        {
            return null;
        }

        return html`<footer>Request ID: <code>${ this.props.requestId }</code></footer>`;
    }
}
