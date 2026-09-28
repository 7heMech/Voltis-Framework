/**
 * `unknown` when every value the field can output is one the column
 * holds, `never` otherwise. A `oneOf()` column narrows its cell to its
 * listed values, so a free string field could hand it anything — the
 * `never` turns that into a type error at the `.unique()` / `.exists()`
 * call.
 */
export type AcceptsFieldOutput<Column extends { readonly $state: { readonly type: unknown } }, Output> =
    [Output] extends [Column["$state"]["type"]] ? unknown : never;
