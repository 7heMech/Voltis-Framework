import { Instant } from "@voltis/modules/DateTime/Instant";
import { text } from "@voltis/modules/Mail/Helpers/text";
import { MailMessage } from "@voltis/modules/Mail/MailMessage";
import { RenderingLinksMailView } from "./Views/RenderingLinksMailView";

export type RenderingLinksMailProps = {
    readonly orderId: number;
    readonly userId: number;

    /** When the confirmation link stops working, as ISO text, so the props stay plain data. */
    readonly confirmBeforeIso: string;
};

/**
 * A mail that builds one link with each link helper, twice over: its mail
 * view builds them for the HTML body, and the mail class itself builds
 * them for the text body, one to a line, each after the helper's name.
 */
export class RenderingLinksMail extends MailMessage<RenderingLinksMailProps>
{
    public static override readonly displayName: string = "RenderingLinksMail";

    public override subject(): string
    {
        return `Links for order ${this.props.orderId}`;
    }

    public override html(): RenderingLinksMailView
    {
        return new RenderingLinksMailView({
            orderId: this.props.orderId,
            userId: this.props.userId,
            confirmBefore: Instant.fromIso(this.props.confirmBeforeIso),
        });
    }

    public override text(): string
    {
        return text`
            route ${ this.route("orders.show", { id: this.props.orderId, tab: "items" }) }
            url ${ this.url("/help", { topic: "orders" }) }
            signedRoute ${ this.signedRoute("unsubscribe", { user: this.props.userId }) }
            temporarySignedRoute ${ this.temporarySignedRoute("confirm", Instant.fromIso(this.props.confirmBeforeIso), { user: this.props.userId }) }
        `;
    }
}
