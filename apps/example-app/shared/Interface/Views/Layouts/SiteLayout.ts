import { config } from 'voltis/config';
import { View, html } from 'voltis/view';
import type { Template } from 'voltis/view';

type SiteLayoutProps = {
    readonly title: string;
    readonly content: Template;
};

/**
 * The frame every server-rendered page of the example app is shown in:
 * the document, its styles, the header and the page's own content.
 *
 * The styles are written into the page, so the layout loads nothing from
 * the front-end build. The engine stamps the request's nonce on the
 * <style> tag, which is what lets it through the content security policy
 * in config/http.ts. A page adds to the <head> by pushing to the `head`
 * stack: its own styles, or the tags assets() writes for a front-end
 * entry, as the streaming demo does for its script.
 */
export class SiteLayout extends View<SiteLayoutProps>
{
    public render(): Template
    {
        return html`
            <!doctype html>
            <html lang="en">
                <head>
                    <meta charset="utf-8">
                    <meta name="viewport" content="width=device-width, initial-scale=1">
                    <title>${ this.props.title } · ${ config.getOrFail<string>('app.name') }</title>
                    <link rel="icon" href="/favicon.ico" sizes="any">
                    <style>
                        *,
                        *::before,
                        *::after {
                            box-sizing: border-box;
                        }

                        body {
                            margin: 0;
                            font-family: system-ui, -apple-system, 'Segoe UI', Roboto, 'Helvetica Neue', Arial, sans-serif;
                            line-height: 1.6;
                            color: #0F172A;
                            background: #F8FAFC;
                        }

                        a {
                            color: #3B82F6;
                        }

                        .site-header {
                            display: flex;
                            align-items: center;
                            justify-content: space-between;
                            gap: 1.5rem;
                            padding: 1rem 1.5rem;
                            border-bottom: 1px solid #E2E8F0;
                            background: #FFFFFF;
                        }

                        .site-name {
                            font-weight: 700;
                            color: #0F172A;
                            text-decoration: none;
                        }

                        .site-nav {
                            display: flex;
                            gap: 1.25rem;
                        }

                        .site-main {
                            max-width: 44rem;
                            margin: 0 auto;
                            padding: 3rem 1.5rem;
                        }

                        h1 {
                            margin: 0 0 1rem;
                            font-size: 2rem;
                            line-height: 1.2;
                        }

                        code {
                            padding: 0.1rem 0.35rem;
                            border-radius: 0.375rem;
                            font-size: 0.875em;
                            background: #EDE9FE;
                        }

                        .field {
                            display: block;
                            margin-top: 1.25rem;
                        }

                        .field-label {
                            display: block;
                            font-weight: 600;
                        }

                        .field input {
                            display: block;
                            width: 100%;
                            margin-top: 0.375rem;
                            padding: 0.625rem 0.75rem;
                            border: 1px solid #CBD5E1;
                            border-radius: 0.5rem;
                            font: inherit;
                        }

                        .field-error {
                            margin: 0.375rem 0 0;
                            font-size: 0.875rem;
                            color: #B91C1C;
                        }

                        .notice {
                            padding: 0.75rem 1rem;
                            border: 1px solid #A7F3D0;
                            border-radius: 0.5rem;
                            background: #ECFDF5;
                        }

                        .button {
                            margin-top: 1.5rem;
                            padding: 0.625rem 1.25rem;
                            border: 0;
                            border-radius: 0.5rem;
                            font: inherit;
                            font-weight: 600;
                            color: #FFFFFF;
                            background: #3B82F6;
                            cursor: pointer;
                        }

                        .muted {
                            color: #64748B;
                        }
                    </style>
                    ${ this.stack('head') }
                </head>
                <body>
                    <header class="site-header">
                        <a class="site-name" href="${ this.route('home') }">Voltis example app</a>
                        <nav class="site-nav">
                            <a href="${ this.route('calendar.index') }">Calendar</a>
                            <a href="${ this.route('calendar.subscribe') }">Subscribe</a>
                        </nav>
                    </header>
                    <main class="site-main">
                        ${ this.props.content }
                    </main>
                </body>
            </html>
        `;
    }
}
