export type OrderJson = {
    readonly id: number;
    readonly sku: string;
    readonly quantity: number;
    readonly note: string | null;
};
