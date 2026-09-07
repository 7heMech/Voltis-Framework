/** The identity a `.references(...)` thunk resolves to — a column reference's table alias and property name. */
export type ReferencedColumnIdentity = {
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
export type ReferencesThunk = () => ReferencedColumnIdentity;
