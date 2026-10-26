import { PartSet } from "@voltis/modules/Database/Orm/Parts/PartSet";
import type { AnyTable } from "@voltis/modules/Database/Orm/Types/AnyTable";
import type { PartDeclarations } from "@voltis/modules/Database/Orm/Types/PartDeclarations";
import type { PartOwnerOf } from "@voltis/modules/Database/Orm/Types/PartOwnerOf";
import type { PartsOf } from "@voltis/modules/Database/Orm/Types/PartsOf";

/**
 * Declares the parts an aggregate root owns, for an aggregate
 * repository's `parts`. They load with the root, one query per declared
 * part, at every level, over every root read at once, and are written
 * with it by membership.
 *
 * ```ts
 * protected override readonly parts = parts(orders, {
 *     lines: ownsMany(orderLines, {
 *         via: orderLines.orderId,
 *         children: (order: Order) => order.getLines(),
 *         toDomain: (row) => OrderLine.reconstitute(row.id, Sku.reconstitute(row.sku), row.quantity),
 *         toRow: (line) => ({ sku: line.getSku().getValue(), quantity: line.getQuantity() }),
 *     }),
 * });
 * ```
 */
export function parts<OwnerTable extends AnyTable, Declarations extends PartDeclarations>(
    owner: OwnerTable,
    declarations: Declarations
): PartSet<OwnerTable, PartOwnerOf<Declarations> & object, PartsOf<Declarations>>
{
    return PartSet.declare(owner, declarations);
}
