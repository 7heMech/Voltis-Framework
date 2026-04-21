export type Invoice = {
    readonly id: string;
    readonly amount: number;
};

export interface InvoiceRepositoryInterface
{
    findById(id: string): Invoice | null;
    all(): readonly Invoice[];
}
