/** The window-only functions a `window_function` node may name (aggregates ride the same node). */
export const WindowFunctionName = {
    RowNumber: "row_number",
    Rank: "rank",
    DenseRank: "dense_rank",
    Ntile: "ntile",
    Lag: "lag",
    Lead: "lead",
    FirstValue: "first_value",
    LastValue: "last_value",
} as const;

export type WindowFunctionName = typeof WindowFunctionName[keyof typeof WindowFunctionName];
