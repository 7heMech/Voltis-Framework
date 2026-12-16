import type { AnyTable } from "#voltis/modules/Database/Orm/Types/AnyTable";

/**
 * Which columns a relation matches rows by, once its foreign keys are
 * found, all by property name: `ownerColumn` is read on the rows the
 * relation loads onto — as they hold it on the rows a load starts
 * from, and as the database stores it on a related row the load read
 * — and `targetColumn` on the related rows, as the database stores
 * them.
 *
 * - `belongs-to`: the owner's foreign key, and the related column it
 *   references; `isNullable` when the owner's column is.
 * - `has-one` / `has-many`: the owner column the related table's
 *   foreign key references, and that foreign key.
 * - `belongs-to-many`: the owner column and the related column the
 *   pivot's two foreign keys reference, and those two foreign keys on
 *   the pivot.
 */
export type ResolvedRelationKeys =
    | {
        readonly kind: "belongs-to";
        readonly ownerColumn: string;
        readonly targetColumn: string;
        readonly isNullable: boolean;
    }
    | {
        readonly kind: "has-one" | "has-many";
        readonly ownerColumn: string;
        readonly targetColumn: string;
    }
    | {
        readonly kind: "belongs-to-many";
        readonly pivot: AnyTable;
        readonly ownerColumn: string;
        readonly pivotOwnerColumn: string;
        readonly pivotTargetColumn: string;
        readonly targetColumn: string;
    };
