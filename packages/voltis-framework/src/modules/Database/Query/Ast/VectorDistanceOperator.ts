/**
 * pgvector's four distance operators. `InnerProduct` is the raw `<#>`
 * (negative inner product) — "smaller is closer" like the other three,
 * which is why it is named as a distance.
 */
export const VectorDistanceOperator = {
    L2: "<->",
    Cosine: "<=>",
    InnerProduct: "<#>",
    L1: "<+>",
} as const;

export type VectorDistanceOperator = typeof VectorDistanceOperator[keyof typeof VectorDistanceOperator];
