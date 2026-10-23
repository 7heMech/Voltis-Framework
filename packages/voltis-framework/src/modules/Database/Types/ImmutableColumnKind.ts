/**
 * The kind of column the unit of work refuses to see changed by hand:
 * a primary-key column (it decides which row an UPDATE lands on), a
 * generated column (the database computes it), or the optimistic-lock
 * version column (the unit of work moves it on each UPDATE, and a new
 * row takes it from the column's default).
 */
export type ImmutableColumnKind = "primary-key" | "generated" | "version";
