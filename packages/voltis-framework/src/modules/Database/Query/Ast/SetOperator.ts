/** The set operations between two select statements. */
export const SetOperator = {
    Union: "union",
    UnionAll: "union all",
    Intersect: "intersect",
    IntersectAll: "intersect all",
    Except: "except",
    ExceptAll: "except all",
} as const;

export type SetOperator = typeof SetOperator[keyof typeof SetOperator];
