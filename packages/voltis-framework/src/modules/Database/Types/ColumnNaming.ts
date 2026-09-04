/**
 * How a table declaration maps property names to column names
 * (`table(name, columns, { columnNaming })`), applied once at
 * declaration and recorded.
 *
 *   SnakeCase — the default: `createdAt` → `created_at`.
 *   AsIs      — the property name IS the column name, for a legacy
 *               camelCase schema.
 *
 * A per-column name given to the column builder overrides either.
 */
export const ColumnNaming = {
    SnakeCase: "snake-case",
    AsIs: "as-is",
} as const;

export type ColumnNaming = typeof ColumnNaming[keyof typeof ColumnNaming];
