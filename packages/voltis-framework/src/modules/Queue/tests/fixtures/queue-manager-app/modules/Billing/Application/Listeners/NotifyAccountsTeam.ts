import { Listener } from "#voltis/modules/Application/Listener";
import type { InvoiceIssuedEvent } from "../Events/InvoiceIssuedEvent";
import { QueuedWorkLog } from "../Services/QueuedWorkLog";

// A queued listener whose class names the queue its deliveries go on.
export class NotifyAccountsTeam extends Listener
{
    public static override readonly queued: boolean = true;

    public static override readonly queue: string = "notifications";

    public static override readonly maxAttempts: number = 4;

    public async handle(event: InvoiceIssuedEvent): Promise<void>
    {
        QueuedWorkLog.record("NotifyAccountsTeam", event);
    }
}
