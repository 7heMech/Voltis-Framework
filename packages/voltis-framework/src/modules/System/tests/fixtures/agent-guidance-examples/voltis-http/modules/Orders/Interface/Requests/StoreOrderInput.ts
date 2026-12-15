export type StoreOrderInput = {
    readonly sku: string;
    readonly quantity: number;
    readonly note?: string | null;
};
