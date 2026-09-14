/** An `order_item`'s explicit null placement; `null` on the node leaves Postgres's default. */
export const NullPlacement = {
    First: "nulls first",
    Last: "nulls last",
} as const;

export type NullPlacement = typeof NullPlacement[keyof typeof NullPlacement];
