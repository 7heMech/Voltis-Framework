import type { DatabaseValue } from "@voltis/modules/Database/Types/DatabaseValue";

/**
 * Parameters for a raw-SQL verb call, in one of two explicit modes
 * selected by the argument's type:
 *
 *   - an **array** is positional mode — the SQL uses dialect-native
 *     `$1`-style placeholders and the text is executed verbatim;
 *   - an **object** is named mode — the SQL uses `:name` placeholders,
 *     compiled to `$n` client-side before the driver sees the text.
 *
 * Named is the house default style; positional stays fully supported.
 * There is deliberately no `?`→`$n` rewriting: `?` is a real Postgres
 * jsonb operator, so that rewrite is inherently ambiguous.
 */
export type QueryParameters = readonly DatabaseValue[] | NamedQueryParameters;

/**
 * Named-mode parameters: each key matches a `:name` placeholder in the
 * statement. A placeholder with no matching key, or a key with no
 * placeholder, fails loud with `SqlCompilationError`.
 */
export type NamedQueryParameters = { readonly [parameterName: string]: DatabaseValue };
