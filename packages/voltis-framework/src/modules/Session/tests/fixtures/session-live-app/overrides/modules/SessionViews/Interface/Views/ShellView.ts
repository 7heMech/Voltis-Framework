// Composed over `live-app` as `modules/SessionViews/Interface/Views/ShellView.ts`.
import { View, html } from "#voltis/modules/View/main";
import type { Template } from "#voltis/modules/View/main";

// The page a front end is loaded into: the session's CSRF token in a
// meta tag, for the page's scripts to send back, and the element the
// front end mounts on.
export class ShellView extends View
{
    public render(): Template
    {
        return html`
            <!doctype html>
            <html lang="en">
                <head>
                    <title>Shell</title>
                    ${ this.csrfMetaTag() }
                </head>
                <body>
                    <div id="app"></div>
                </body>
            </html>
        `;
    }
}
