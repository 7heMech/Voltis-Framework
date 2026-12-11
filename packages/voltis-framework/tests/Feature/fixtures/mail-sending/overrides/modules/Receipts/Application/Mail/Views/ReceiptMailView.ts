// Composed over `minimal-app` as `modules/Receipts/Application/Mail/Views/ReceiptMailView.ts`.
import { MailView } from "#voltis/modules/Mail/main";
import { html } from "#voltis/modules/View/main";
import type { Template } from "#voltis/modules/View/main";

export type ReceiptMailViewProps = {
    readonly heading: string;
    readonly orderNumber: string;
};

/**
 * The HTML body of ReceiptMail: its heading, and a link to the order's
 * page, which the view builds itself on the app's address.
 */
export class ReceiptMailView extends MailView<ReceiptMailViewProps>
{
    public override render(): Template
    {
        return html`
            <html>
                <body>
                    <h1>${ this.props.heading }</h1>
                    <p><a href="${ this.route("receipts.show", { orderNumber: this.props.orderNumber }) }">See your order</a></p>
                </body>
            </html>
        `;
    }
}
