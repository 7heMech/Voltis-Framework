/** The prefix / postfix operators the `unary` node can carry. */
export const UnaryOperator = {
    Not: "not",
    Negate: "-",
    IsNull: "is null",
    IsNotNull: "is not null",
    IsTrue: "is true",
    IsFalse: "is false",
} as const;

export type UnaryOperator = typeof UnaryOperator[keyof typeof UnaryOperator];
