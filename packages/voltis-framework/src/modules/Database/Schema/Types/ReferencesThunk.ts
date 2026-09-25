/**
 * What a `.references(...)` thunk resolves to: a column reference's
 * table alias and property name. Also the return annotation the thunk
 * needs when it names the table's own key — a tree's parent,
 * `foreignId((): ReferencedColumn => categories.id)` inside
 * `categories`' own `table()` call: without it the compiler infers the
 * thunk's return type from its body, which needs the type of
 * `categories`, which is still being computed, and `categories`
 * collapses to `any`. With it, the body is checked once the table's
 * type exists.
 */
export type ReferencedColumn = {
    readonly $table: string;
    readonly $column: string;
};

/**
 * A `.references(() => other.column)` declaration — a thunk, so two
 * tables that reference each other declare cleanly in either order.
 * Recorded only in this phase; the join shorthand, ORM relations and
 * migrations are its consumers. Typed against the column's identity,
 * which both the userland lens and the runtime column class carry.
 */
export type ReferencesThunk = () => ReferencedColumn;
