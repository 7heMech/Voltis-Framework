// Composed over `minimal-app` as `modules/Pages/Interface/Views/WelcomeView.ts`.
import { View, html } from "#voltis/modules/View/main";
import type { Template } from "#voltis/modules/View/main";

// A server-rendered page with an inline style, so the response's nonce
// must reach the tag, and a value from the request, so it must be
// escaped on its way into the page.
export class WelcomeView extends View<{ readonly visitorName: string }>
{
    public render(): Template
    {
        return html`
            <!doctype html>
            <html lang="en">
                <head>
                    <title>Welcome</title>
                    <style>body { margin: 0; }</style>
                </head>
                <body>
                    <h1>Welcome, ${ this.props.visitorName }</h1>
                </body>
            </html>
        `;
    }
}
