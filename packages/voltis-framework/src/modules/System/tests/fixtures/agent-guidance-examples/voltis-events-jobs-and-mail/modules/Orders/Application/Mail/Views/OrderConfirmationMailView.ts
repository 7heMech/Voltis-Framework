import { MailView } from 'voltis/mail';
import { html } from 'voltis/view';
import type { Template } from 'voltis/view';

type OrderConfirmationMailViewProps = {
    readonly name: string;
    readonly orderUrl: string;
};

export class OrderConfirmationMailView extends MailView<OrderConfirmationMailViewProps>
{
    public render(): Template
    {
        return html`
            <h1>Thank you, ${ this.props.name }</h1>
            <p><a href="${ this.props.orderUrl }">Follow your order</a></p>
        `;
    }
}
