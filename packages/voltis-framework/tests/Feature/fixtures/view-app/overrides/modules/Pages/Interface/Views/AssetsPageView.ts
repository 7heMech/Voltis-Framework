// Composed over `minimal-app` as `modules/Pages/Interface/Views/AssetsPageView.ts`.
import { View, html } from "@voltis/modules/View/main";
import type { Template } from "@voltis/modules/View/main";

// A page that loads the front end's entry: from the build's manifest, or
// from a running Vite development server in development.
export class AssetsPageView extends View
{
    public render(): Template
    {
        return html`
            <!doctype html>
            <html lang="en">
                <head>
                    <title>Assets</title>
                    ${ this.assets("shared/resources/main.ts") }
                </head>
                <body>
                    <div id="app"></div>
                </body>
            </html>
        `;
    }
}
