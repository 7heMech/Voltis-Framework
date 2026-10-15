import type { AnyTable } from "@voltis/modules/Database/Orm/Types/AnyTable";
import type { InferRow } from "@voltis/modules/Database/Schema/Types/InferRow";

/**
 * The names a relation may not take, as a type that refuses them: a
 * handle's own methods (`where()`, `withTrashed()`, and `exists()` /
 * `count()` with the relation filters) and `onlyTrashed`, kept for one;
 * a `$`-prefixed name, which handles keep for their own fields; and a
 * column of the table the relation hangs from, whose value the loaded
 * relation would replace on the row.
 */
export type RelationNameRules<OwnerTable extends AnyTable> =
    & {
        readonly where?: never;
        readonly withTrashed?: never;
        readonly onlyTrashed?: never;
        readonly exists?: never;
        readonly count?: never;
    }
    & { readonly [ReservedName: `$${string}`]: never }
    & { readonly [ColumnPropertyName in keyof InferRow<OwnerTable>]?: never };
