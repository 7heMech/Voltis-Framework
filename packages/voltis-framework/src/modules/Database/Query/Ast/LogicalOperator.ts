/** The n-ary connectives of a `logical` node; same-operator nesting flattens. */
export const LogicalOperator = {
    And: "and",
    Or: "or",
} as const;

export type LogicalOperator = typeof LogicalOperator[keyof typeof LogicalOperator];
