/**
 * Every infix operator the grammar can emit between two expressions,
 * spelt as Postgres spells it — a closed vocabulary: an expression
 * composes other expressions with THESE operators, and there is no
 * path from userland text to an operator.
 */
export const BinaryOperator = {
    Equal: "=",
    NotEqual: "<>",
    GreaterThan: ">",
    GreaterThanOrEqual: ">=",
    LessThan: "<",
    LessThanOrEqual: "<=",
    Like: "like",
    NotLike: "not like",
    ILike: "ilike",
    NotILike: "not ilike",
    Regex: "~",
    IRegex: "~*",
    Plus: "+",
    Minus: "-",
    Times: "*",
    DividedBy: "/",
    Modulo: "%",
    Concat: "||",
    IsDistinctFrom: "is distinct from",
    IsNotDistinctFrom: "is not distinct from",
    Contains: "@>",
    ContainedBy: "<@",
    JsonHasKey: "?",
    JsonHasAnyKey: "?|",
    JsonHasAllKeys: "?&",
    JsonDeletePath: "#-",
    JsonPathExists: "@?",
    ArrayOverlaps: "&&",
    FullTextMatch: "@@",
} as const;

export type BinaryOperator = typeof BinaryOperator[keyof typeof BinaryOperator];
