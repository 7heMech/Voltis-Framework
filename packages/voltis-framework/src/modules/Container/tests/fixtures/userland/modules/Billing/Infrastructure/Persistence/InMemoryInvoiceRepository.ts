import type { Invoice, InvoiceRepositoryInterface } from "./Contracts/InvoiceRepositoryInterface";

export class InMemoryInvoiceRepository implements InvoiceRepositoryInterface
{
    public findById(id: string): Invoice | null
    {
        void id;
        return null;
    }

    public all(): readonly Invoice[]
    {
        return [];
    }
}
