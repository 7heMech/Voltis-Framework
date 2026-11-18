import type { ErrorViewProps } from "@voltis/modules/Http/ExceptionHandling/Types/ErrorViewProps";
import { html } from "@voltis/modules/View/Helpers/html";
import type { Template } from "@voltis/modules/View/Template";
import { View } from "@voltis/modules/View/View";

/**
 * The framework's built-in HTML error page: a status, a message, and,
 * for a failed validation, the messages of each field. It stands alone,
 * with a small inline style and nothing loaded from elsewhere.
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
                            display: grid;
                            place-items: center;
                            font: 16px/1.5 system-ui, -apple-system, Segoe UI, Roboto, sans-serif;
                            background: #f6f7f9;
                            color: #1a1a1a;
                        }

                        .card {
                            max-width: 36rem;
                            padding: 2.5rem;
                        }

                        h1 {
                            margin: 0 0 .25rem;
                            font-size: 3rem;
                            font-weight: 700;
                        }

                        p {
                            margin: 0;
                            color: #555;
                        }

                        ul {
                            margin: 1rem 0 0;
                            padding-left: 1.25rem;
                            color: #555;
                        }

                        li {
                            margin: .25rem 0;
                        }

                        strong {
                            color: #1a1a1a;
                        }

                        @media (prefers-color-scheme: dark) {
                            body {
                                background: #111;
                                color: #f0f0f0;
                            }

                            p, ul {
                                color: #aaa;
                            }

                            strong {
                                color: #f0f0f0;
                            }
                        }
                    </style>
                </head>
                <body>
                    <div class="card">
                        <h1>${ this.props.status }</h1>
                        <p>${ this.props.message }</p>
                        ${ this.fieldList() }
                    </div>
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
