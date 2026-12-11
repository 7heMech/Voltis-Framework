import { ExcludedReference } from "#voltis/modules/Database/Query/Expressions/ExcludedReference";
import type { CiphertextMark, CiphertextRefusedMembers } from "#voltis/modules/Database/Query/Expressions/Types/CiphertextMark";
import type { ColumnExpression } from "#voltis/modules/Database/Query/Expressions/Columns/ColumnExpression";

/**
 * `excluded.column` inside an `on conflict … do update` arm — the row
 * that was proposed for insertion. An encrypted column's reference
 * carries the ciphertext mark, so the token lands only where the
 * runtime accepts it — the same encrypted column, never a plain one —
 * and its comparison and ordering members are typed away, since the
 * token compares equal to nothing.
 */
export function excluded<Column extends ColumnExpression>(
    column: Column
): Column extends CiphertextMark ? ExcludedReference<Column["$type"]> & CiphertextMark & CiphertextRefusedMembers : ExcludedReference<Column["$type"]>
{
    // The lens cast: the mark is a phantom the column decides; the
    // runtime object carries the cipher facts either way.
    return new ExcludedReference(column) as Column extends CiphertextMark
        ? ExcludedReference<Column["$type"]> & CiphertextMark & CiphertextRefusedMembers
        : ExcludedReference<Column["$type"]>;
}
