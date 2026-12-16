import { html } from "#voltis/modules/View/Helpers/html";
import type { Template } from "#voltis/modules/View/Template";
import { MailView } from "#voltis/modules/Mail/MailView";

export type WelcomeMailViewProps = {
    readonly opening: string;
    readonly accentColour: string;
};

/** The HTML body of `WelcomeMail`: its opening, in the accent colour it is given. */
export class WelcomeMailView extends MailView<WelcomeMailViewProps>
{
    public override render(): Template
    {
        return html`
            <html>
                <body>
                    <h1 style="${ this.styles({ color: this.props.accentColour }) }">${ this.props.opening }</h1>
                    <p>Thank you for joining.</p>
                </body>
            </html>
        `;
    }
}
