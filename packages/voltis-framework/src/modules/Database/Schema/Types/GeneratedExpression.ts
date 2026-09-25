import type { Expression } from "@voltis/modules/Database/Query/Expressions/Expression";

/**
 * What a `.generatedAs(...)` thunk returns: an expression of the
 * column's cell type over any alias, nullable or not. Also the return
 * annotation the thunk needs when it names the table's own columns —
 * `text().generatedAs((): GeneratedExpression<string> => events.title.lower())`
 * inside `events`' own `table()` call: without the annotation the
 * compiler infers the thunk's return type from its body, which needs
 * the type of `events`, which is still being computed, and `events`
 * collapses to `any`. With it, the body is checked once the table's
 * type exists.
 */
export type GeneratedExpression<Cell> = Expression<Cell, string, boolean>;
