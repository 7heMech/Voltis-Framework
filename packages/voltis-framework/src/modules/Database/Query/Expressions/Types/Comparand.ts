import type { Expression } from "@voltis/modules/Database/Query/Expressions/Expression";

/**
 * What a comparison accepts beside a value of the cell type: an
 * expression of that type (nullable or not, never-null or not) from
 * any table — the references union into the result's `$refs`.
 */
export type Comparand<Type, OtherRefs extends string> = Type | Expression<Type | null, OtherRefs, boolean>;
