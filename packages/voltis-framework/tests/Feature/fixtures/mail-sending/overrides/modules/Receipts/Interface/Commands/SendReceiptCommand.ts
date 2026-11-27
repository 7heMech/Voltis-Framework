// Composed over `minimal-app` as `modules/Receipts/Interface/Commands/SendReceiptCommand.ts`.
import { Command, defineSignature, Input } from "@voltis/modules/Console/main";
import { log } from "@voltis/modules/Logging/main";
import { MailManager } from "@voltis/modules/Mail/main";
import { ReceiptMail } from "../../Application/Mail/ReceiptMail";

/**
 * Sends one order's receipt through an injected MailManager, prints the
 * id of the message it sent, and once the send has returned logs a
 * record on the Witness channel, which the suite reads the log through.
 */
export class SendReceiptCommand extends Command
{
    public static readonly signature = defineSignature("receipts:send")
        .argument("order-number", { description: "The order the receipt is for" })
        .argument("to", { description: "The address the receipt goes to" });

    public static readonly description = "Send the receipt for one order.";

    public constructor(private readonly mail: MailManager)
    {
        super();
    }

    public async handle(input: Input<typeof SendReceiptCommand.signature>): Promise<number>
    {
        const orderNumber = input.argument("order-number");
        const sentMail = await this.mail.to(input.argument("to")).send(ReceiptMail, { orderNumber: orderNumber });

        log().channel("Witness").info("The send returned.", { orderNumber: orderNumber });
        this.io.line(`Sent message ${sentMail.messageId}`);

        return Command.SUCCESS;
    }
}
