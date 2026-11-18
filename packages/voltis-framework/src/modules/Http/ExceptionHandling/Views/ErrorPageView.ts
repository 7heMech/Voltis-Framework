import type { ErrorViewProps } from "@voltis/modules/Http/ExceptionHandling/Types/ErrorViewProps";
import { html } from "@voltis/modules/View/Helpers/html";
import type { Template } from "@voltis/modules/View/Template";
import { View } from "@voltis/modules/View/View";

/**
 * The framework's built-in HTML error page: a status, a message, and,
 * for a failed validation, the messages of each field. It stands alone,
 * with a small inline style and nothing loaded from elsewhere.
 *
 * The style names no colour of its own. The page is drawn in the
 * browser's own background and text colours (the CSS system colours
 * `Canvas` and `CanvasText`), light or dark as the visitor's device is
 * set, with the secondary text a mix of the two, so it sits beside any
 * application's design. A browser too old to mix colours draws the
 * secondary text in the text colour.
 *
 * It never shows a stack trace or any detail of the failure. The
 * message and the field names come from the request, so every value is
 * written through a template, which escapes it.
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
                            color: CanvasText;
                        }

                        main {
                            box-sizing: border-box;
                            width: 100%;
                            max-width: 34rem;
                            padding: 2rem 1.5rem;
                            text-align: center;
                        }

                        h1 {
                            margin: 0;
                            font-size: 4rem;
                            font-weight: 600;
                            line-height: 1;
                            letter-spacing: -0.03em;
                            font-variant-numeric: tabular-nums;
                        }

                        p {
                            margin: 0.75rem 0 0;
                            color: color-mix(in srgb, CanvasText 62%, Canvas);
                            overflow-wrap: anywhere;
                        }

                        ul {
                            display: inline-block;
                            margin: 1.5rem 0 0;
                            padding: 1.25rem 0 0;
                            border-top: 1px solid color-mix(in srgb, CanvasText 16%, Canvas);
                            list-style: none;
                            text-align: left;
                            color: color-mix(in srgb, CanvasText 62%, Canvas);
                            overflow-wrap: anywhere;
                        }

                        li + li {
                            margin-top: 0.375rem;
                        }

                        strong {
                            font-weight: 600;
                            color: CanvasText;
                        }
                    </style>
                </head>
                <body>
                    <main>
                        <h1>${ this.props.status }</h1>
                        <p>${ this.props.message }</p>
                        ${ this.fieldList() }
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
}
