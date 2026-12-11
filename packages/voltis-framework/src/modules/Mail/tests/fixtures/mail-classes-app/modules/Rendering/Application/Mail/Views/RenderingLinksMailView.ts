import type { Instant } from "#voltis/modules/DateTime/Instant";
import { MailView } from "#voltis/modules/Mail/MailView";
import { html } from "#voltis/modules/View/Helpers/html";
import type { Template } from "#voltis/modules/View/Template";

export type RenderingLinksMailViewProps = {
    readonly orderId: number;
    readonly userId: number;
    readonly confirmBefore: Instant;
};

/** An HTML body holding one link from each of a mail view's link helpers, each in an element named for its helper. */
export class RenderingLinksMailView extends MailView<RenderingLinksMailViewProps>
{
    public override render(): Template
    {
        return html`
            <html>
                <body>
                    <p><a id="route" href="${ this.route("orders.show", { id: this.props.orderId, tab: "items" }) }">Your order</a></p>
                    <p><a id="url" href="${ this.url("/help", { topic: "orders" }) }">Help</a></p>
                    <p><a id="signedRoute" href="${ this.signedRoute("unsubscribe", { user: this.props.userId }) }">Unsubscribe</a></p>
                    <p><a id="temporarySignedRoute" href="${ this.temporarySignedRoute("confirm", this.props.confirmBefore, { user: this.props.userId }) }">Confirm</a></p>
                </body>
            </html>
        `;
    }
}
