import type { InvoiceRepositoryInterface } from "../../Infrastructure/Persistence/Contracts/InvoiceRepositoryInterface";

export class InvoiceService
{
    public constructor(private readonly invoiceRepository: InvoiceRepositoryInterface)
    {
    }

    public async fetchAll(): Promise<number>
    {
        const invoices = this.invoiceRepository.all();
        return invoices.length;
    }

    public async fetchById(id: string, optionalHint?: string): Promise<number>
    {
        void id;
        void optionalHint;
        return 0;
    }
}
