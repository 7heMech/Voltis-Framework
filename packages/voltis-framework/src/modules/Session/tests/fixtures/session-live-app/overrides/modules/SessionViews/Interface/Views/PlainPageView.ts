// Composed over `live-app` as `modules/SessionViews/Interface/Views/PlainPageView.ts`.
import { View, html } from "#voltis/modules/View/main";
import type { Template } from "#voltis/modules/View/main";

// A page that calls no session helper, so it must store no session.
export class PlainPageView extends View
{
    public render(): Template
    {
        return html`
            <!doctype html>
            <html lang="en">
                <head>
                    <title>Plain</title>
                </head>
                <body>
                    <p>A page with nothing of the session in it.</p>
                </body>
            </html>
        `;
    }
}
