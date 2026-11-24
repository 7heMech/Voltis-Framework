// Composed over `minimal-app` as `modules/Pages/Interface/Views/FallbackPageView.ts`.
import { View, html } from "@voltis/modules/View/main";
import type { Template } from "@voltis/modules/View/main";

// What the fallback route answers a page request with no route with.
export class FallbackPageView extends View
{
    public render(): Template
    {
        return html`
            <!doctype html>
            <html lang="en">
                <head>
                    <title>Not here</title>
                </head>
                <body>
                    <p>The fallback page.</p>
                </body>
            </html>
        `;
    }
}
