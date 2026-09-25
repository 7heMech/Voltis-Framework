/**
 * A column a string field's `.unique()` / `.exists()` can check: a text
 * column (`text`, `varchar`, `citext` or `uuid`), or a plain `bigint()`,
 * whose int8 arrives as a string. The family and SQL type decide it,
 * not the cell type alone — `numeric`, `tsvector` and a JSON string
 * shape carry string cells too, and none of them compares as the rule
 * needs. An encrypted column's family never matches.
 */
export type StringCheckColumn = {
    readonly $table: string;
    readonly $column: string;
    readonly $state: { readonly type: string };
} & (
    | { readonly $family: "text"; readonly $sqlType: "text" | "varchar" | "citext" | "uuid" }
    | { readonly $family: "numeric"; readonly $sqlType: "int8" | "bigserial" }
);
