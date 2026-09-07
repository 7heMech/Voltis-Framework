import type { DatabaseValue } from "@voltis/modules/Database/Types/DatabaseValue";
import type { ExpressionNode } from "@voltis/modules/Database/Query/Ast/ExpressionNode";

/**
 * What `.default(...)` recorded: a value or an expression (`now()`).
 * RECORDED ONLY in this phase — the database applies its own default
 * when the column is omitted from an insert, which is the only honest
 * behaviour; the migrations phase is the consumer.
 */
export type ColumnDefault =
    | { readonly kind: "value"; readonly value: DatabaseValue }
    | { readonly kind: "expression"; readonly expression: ExpressionNode };
