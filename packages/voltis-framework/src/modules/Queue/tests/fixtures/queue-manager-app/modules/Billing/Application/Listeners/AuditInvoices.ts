import { Listener } from "#voltis/modules/Application/Listener";
import type { InvoiceIssuedEvent } from "../Events/InvoiceIssuedEvent";

// Deliberately left unexported: this is the mistake the fixture exists to
// show. A queued listener with no static export path is not registered by
// a production build, so a worker could not load it again, and the queue
// refuses its deliveries. The function below is only how a test reaches a
// class it cannot import, never a pattern for an app: a real app declares
// `export class AuditInvoices extends Listener` and needs nothing else.
class AuditInvoices extends Listener
{
    public static override readonly queued: boolean = true;

    public async handle(_event: InvoiceIssuedEvent): Promise<void>
    {
        // Never run: the queue refuses the class before a delivery is queued.
    }
}

export function auditInvoicesListenerClass(): typeof AuditInvoices
{
    return AuditInvoices;
}
