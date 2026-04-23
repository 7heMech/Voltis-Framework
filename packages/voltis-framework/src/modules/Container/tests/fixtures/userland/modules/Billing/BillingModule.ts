import { InMemoryInvoiceRepository } from "./Infrastructure/Persistence/InMemoryInvoiceRepository";

export class BillingModule
{
    public register(): void
    {
        void InMemoryInvoiceRepository;
    }

    public boot(): void
    {
        // no-op
    }
}
