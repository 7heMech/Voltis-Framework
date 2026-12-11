import { ApplicationEvent } from "#voltis/modules/Application/ApplicationEvent";

// Deliberately left unexported: this is the mistake the fixture exists to
// show. An event with no static export path is not registered by a
// production build, so a worker could not load it again to rebuild it, and
// the queue refuses to queue it for a listener. The function below is only
// how a test reaches a class it cannot import, never a pattern for an app:
// a real app declares `export class InvoiceVoidedEvent extends
// ApplicationEvent` and needs nothing else.
class InvoiceVoidedEvent extends ApplicationEvent
{
    public constructor(public readonly invoiceId: string)
    {
        super();
    }
}

export function invoiceVoidedEventClass(): typeof InvoiceVoidedEvent
{
    return InvoiceVoidedEvent;
}
