/** The three `MERGE` arm conditions. */
export const MergeMatch = {
    Matched: "matched",
    NotMatched: "not matched",
    NotMatchedBySource: "not matched by source",
} as const;

export type MergeMatch = typeof MergeMatch[keyof typeof MergeMatch];
