import { ApplicationEvent } from "#voltis/modules/Application/ApplicationEvent";

// The application event the fixture's queued listener hears.
export class InvoiceIssuedEvent extends ApplicationEvent
{
    public constructor(
        public readonly invoiceId: string,
        public readonly amountPence: number
    )
    {
        super();
    }
}
