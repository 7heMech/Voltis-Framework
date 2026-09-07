import type { BindNode } from "@voltis/modules/Database/Query/Ast/ExpressionNode";
import type { DatabaseValue } from "@voltis/modules/Database/Types/DatabaseValue";

/**
 * The bind boundary for a value whose static type is a phantom cell
 * type: by construction — the declaration lens guarantees it — every
 * cell type is a member of the value domain, so the ONE widening from
 * the phantom to `DatabaseValue` lives here. A family that needs a
 * cast on its comparands overrides `bindComparand` instead.
 */
export class BindNodes
{
    public static plain(value: unknown): BindNode
    {
        return { kind: "bind", value: value as DatabaseValue, castTo: null };
    }
}
