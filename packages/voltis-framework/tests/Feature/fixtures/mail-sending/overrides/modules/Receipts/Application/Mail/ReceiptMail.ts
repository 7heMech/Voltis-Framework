// Composed over `minimal-app` as `modules/Receipts/Application/Mail/ReceiptMail.ts`.
import { RequestScope } from "@voltis/modules/Container/main";
import { log } from "@voltis/modules/Logging/main";
import { text } from "@voltis/modules/Mail/main";
import { MailMessage } from "../../../../shared/Application/Mail/MailMessage";
import { ReceiptWording } from "../Services/ReceiptWording";
import { ReceiptMailView } from "./Views/ReceiptMailView";

export type ReceiptMailProps = {
    readonly orderNumber: string;
};

/**
 * The receipt for one order: a mail class the container builds with a
 * dependency, with an HTML body from a mail view and a text body from
 * the text tag, each linking to the order's page on the app's address.
 * It names no sender, so it is from the one `config/mail.ts` names.
 * Each time a receipt is built, it logs a record on the Witness channel
 * naming the kind of scope it was built in: a request's, a command's,
 * or the job a queued mail is delivered by.
 */
export class ReceiptMail extends MailMessage<ReceiptMailProps>
{
    public static override readonly displayName: string = "ReceiptMail";

    public constructor(private readonly wording: ReceiptWording)
    {
        super();
    }

    public override subject(): string
    {
        // The framework calls subject() once for each mail it builds.
        log().channel("Witness").info("The receipt was built.", {
            orderNumber: this.props.orderNumber,
            scopeChannel: RequestScope.currentFrame()?.channel ?? null,
        });

        return this.wording.headingFor(this.props.orderNumber);
    }

    public override html(): ReceiptMailView
    {
        return new ReceiptMailView({
            heading: this.wording.headingFor(this.props.orderNumber),
            orderNumber: this.props.orderNumber,
        });
    }

    public override text(): string
    {
        return text`
            ${ this.wording.headingFor(this.props.orderNumber) }

            See your order at ${ this.route("receipts.show", { orderNumber: this.props.orderNumber }) }
        `;
    }
}
