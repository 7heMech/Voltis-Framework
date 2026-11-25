import { MailView } from 'voltis/mail';
import { html } from 'voltis/view';
import type { Template } from 'voltis/view';

type MailLayoutProps = {
    readonly title: string;
    readonly content: Template;
};

/**
 * The frame every email of the example app is shown in: the document,
 * its styles, the logo, the mail's own content and a footer.
 *
 * Fixed CSS is written as it is, in the <style> block and in style
 * attributes. The logo is carried inside the email by embed(), so it
 * shows without the mail client loading anything from the web, and the
 * footer's link is a full URL, as every link in an email is.
 */
export class MailLayout extends MailView<MailLayoutProps>
{
    public render(): Template
    {
        return html`
            <!doctype html>
            <html lang="en">
                <head>
                    <meta charset="utf-8">
                    <meta name="viewport" content="width=device-width, initial-scale=1">
                    <title>${ this.props.title }</title>
                    <style>
                        body {
                            margin: 0;
                            padding: 24px;
                            font-family: Arial, sans-serif;
                            line-height: 1.5;
                            color: #0f172a;
                            background: #f8fafc;
                        }

                        a {
                            color: #3b82f6;
                        }
                    </style>
                </head>
                <body>
                    <div style="max-width: 560px; margin: 0 auto; padding: 24px; border-radius: 8px; background: #ffffff;">
                        <img src="${ this.embed('public/img/logo.png') }" alt="Example app" width="48" height="48">
                        ${ this.props.content }
                        <p style="margin: 32px 0 0; font-size: 12px; color: #64748b;">
                            Sent by <a href="${ this.url('/') }">the example app</a>.
                        </p>
                    </div>
                </body>
            </html>
        `;
    }
}
