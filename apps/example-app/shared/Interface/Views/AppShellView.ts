import { config } from 'voltis/config';
import { View, html } from 'voltis/view';
import type { Template } from 'voltis/view';

type AppShellViewProps = {
    /**
     * Whether the request has a session. With one, the shell writes the
     * session's CSRF token for the browser's client to send back.
     */
    readonly hasSession: boolean;
};

/**
 * The one HTML page the Vue application starts in. The server answers
 * every page address with it, and the Vue router then shows the page
 * that address names.
 *
 * assets() writes the tags that load the front end: the files Vite
 * built, or, under `bun run dev`, the entry from Vite's development
 * server.
 */
export class AppShellView extends View<AppShellViewProps>
{
    public render(): Template
    {
        return html`
            <!doctype html>
            <html lang="en">
                <head>
                    <meta charset="utf-8">
                    <meta name="viewport" content="width=device-width, initial-scale=1">
                    <title>${ config.getOrFail<string>('app.name') }</title>
                    <meta name="application-name" content="${ config.getOrFail<string>('app.name') }">
                    <link rel="icon" href="/favicon.ico" sizes="any">
                    ${ this.props.hasSession ? this.csrfMetaTag() : null }
                    ${ this.assets('shared/resources/main.ts') }
                </head>
                <body>
                    <div id="app"></div>
                </body>
            </html>
        `;
    }
}
