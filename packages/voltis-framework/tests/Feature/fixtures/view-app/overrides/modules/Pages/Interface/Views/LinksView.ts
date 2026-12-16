// Composed over `minimal-app` as `modules/Pages/Interface/Views/LinksView.ts`.
import { View, html } from "#voltis/modules/View/main";
import type { Template } from "#voltis/modules/View/main";

// A page whose links are written by the view's link helpers: a named
// route, a path with a query, and a full URL for a canonical link.
export class LinksView extends View
{
    public render(): Template
    {
        return html`
            <!doctype html>
            <html lang="en">
                <head>
                    <title>Links</title>
                    <link rel="canonical" href="${ this.url("/links", {}, { absolute: true }) }">
                </head>
                <body>
                    <a id="named" href="${ this.route("pages.welcome") }">Welcome</a>
                    <a id="path" href="${ this.url("/welcome", { name: "Ada" }) }">Ada</a>
                </body>
            </html>
        `;
    }
}
