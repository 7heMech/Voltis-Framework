import { MailView } from 'voltis/mail';
import { html } from 'voltis/view';
import type { Template } from 'voltis/view';

type MailButtonProps = {
    readonly label: string;

    /** Where the button leads: a full URL, as a mail's link helpers build. */
    readonly url: string;

    /** The button's background colour, such as '#3b82f6'. */
    readonly colour: string;
};

/**
 * A link drawn as a button, for a mail's one main action. Its fixed
 * styles are written in the template. Its colour is a value, so it goes
 * through styles(), which checks it before it is written.
 */
export class MailButton extends MailView<MailButtonProps>
{
    public render(): Template
    {
        return html`
            <p>
                <a
                    href="${ this.props.url }"
                    style="display: inline-block; padding: 12px 20px; border-radius: 6px; color: #ffffff; text-decoration: none; ${ this.styles({ backgroundColor: this.props.colour }) }"
                >${ this.props.label }</a>
            </p>
        `;
    }
}
