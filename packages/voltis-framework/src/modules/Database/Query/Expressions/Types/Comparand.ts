import type { Expression } from "@voltis/modules/Database/Query/Expressions/Expression";
import type { NoCiphertext } from "@voltis/modules/Database/Query/Expressions/Types/CiphertextMark";

/**
 * What a comparison accepts beside a value of the cell type: an
 * expression of that type (nullable or not, never-null or not) from
 * any table — the references union into the result's `$refs` — but
 * never an encrypted one: the database holds only its ciphertext, so
 * a comparison against it could match nothing.
 */
export type Comparand<Type, OtherRefs extends string> = Type | (Expression<Type | null, OtherRefs, boolean> & NoCiphertext);
