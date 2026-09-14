import { ColumnFamily } from "@voltis/modules/Database/Schema/Types/ColumnFamily";
import { DeclaredDecode } from "@voltis/modules/Database/Schema/Types/DeclaredDecode";
import { Expression } from "@voltis/modules/Database/Query/Expressions/Expression";

/**
 * `merge_action()` — which arm a `MERGE` took for the row, typed as its
 * literal union and landing under `mergeAction` unless renamed. The
 * `$mergeAction` marker is what lets a MERGE's `returning()` accept it
 * and a `select()` refuse it at compile time.
 */
export class MergeActionExpression extends Expression<"INSERT" | "UPDATE" | "DELETE", never, true, "mergeAction">
{
    public declare readonly $mergeAction: true;
    public declare readonly $family: "text";

    public constructor()
    {
        super({
            node: { kind: "merge_action" },
            referencedAliases: [],
            family: ColumnFamily.Text,
            decode: DeclaredDecode.None,
            isNeverNull: true,
            defaultKey: "mergeAction",
        });
    }
}
