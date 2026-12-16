// Composed over `minimal-app` as `modules/Receipts/Interface/Routes/receipts.routes.ts`.
import { HttpStatus } from "#voltis/modules/Http/main";
import type { QueryValue, Router } from "#voltis/modules/Http/main";
import { log } from "#voltis/modules/Logging/main";
import { Mail } from "#voltis/modules/Mail/main";
import { ReceiptMail } from "../../Application/Mail/ReceiptMail";

/**
 * The routes the mail feature suite drives. Each sends or queues one
 * order's receipt through the Mail facade, as a route closure with no
 * constructor to inject through does, to the address its `to` query
 * value names, and once the call has returned logs a record on the
 * Witness channel: the suite reads the log through that record, so it
 * never judges a log the call's records may not have reached yet.
 */
export function registerReceiptRoutes(router: Router): void
{
    // GET /receipts/:orderNumber: the page a receipt links to.
    router.get("/receipts/:orderNumber", (context) => {
        return context.response.json({ orderNumber: context.request.params.orderNumber });
    }).name("receipts.show");

    // POST /receipts/:orderNumber/mail: sends the receipt now, and
    // answers with the id of the message it sent.
    router.post("/receipts/:orderNumber/mail", async (context) => {
        const orderNumber = context.request.params.orderNumber;
        const recipient = recipientNamedBy(context.request.query.get("to"));
        const sentMail = await Mail.to(recipient).send(ReceiptMail, { orderNumber: orderNumber });

        log().channel("Witness").info("The send returned.", { orderNumber: orderNumber });

        return context.response.json({ messageId: sentMail.messageId });
    });

    // POST /receipts/:orderNumber/mail/queued: queues the receipt on the
    // app's default queue connection, the sync one.
    router.post("/receipts/:orderNumber/mail/queued", async (context) => {
        const orderNumber = context.request.params.orderNumber;
        const recipient = recipientNamedBy(context.request.query.get("to"));

        await Mail.to(recipient).queue(ReceiptMail, { orderNumber: orderNumber });

        log().channel("Witness").info("The queue call returned.", { orderNumber: orderNumber });

        return context.response.json({ queued: true }, HttpStatus.ACCEPTED);
    });
}

function recipientNamedBy(toQueryValue: QueryValue | null): string
{
    if (typeof toQueryValue !== "string" || toQueryValue === "")
    {
        throw new Error("Each receipt request names the address its mail goes to with a `to` query value.");
    }

    return toQueryValue;
}
