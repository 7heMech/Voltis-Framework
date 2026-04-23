import { InvoiceService } from "./InvoiceService";

export class BillingOrchestrator
{
    public constructor(private readonly invoiceService: InvoiceService)
    {
    }

    public async run(): Promise<number>
    {
        return this.invoiceService.fetchAll();
    }
}
