import type { OwnedPart } from "@voltis/modules/Database/Orm/Parts/OwnedPart";
import type { AnyTable } from "@voltis/modules/Database/Orm/Types/AnyTable";
import type { PartCardinality } from "@voltis/modules/Database/Orm/Types/PartCardinality";

/** The owner one declaration's `children` takes. */
type OwnerOfPart<Declaration> = Declaration extends OwnedPart<infer OwnerType, AnyTable, object, PartCardinality>
    ? OwnerType
    : never;

/**
 * The owner a set of part declarations reads its parts from: a type
 * every declaration's `children` takes, so the intersection of theirs.
 * One declaration reading another root's type therefore makes the set
 * fit no repository whose root is not that type too. Each owner is read
 * in a parameter position, where inferring from several gives their
 * intersection; no declarations fit any owner.
 */
export type PartOwnerOf<Declarations> =
    { [PartName in keyof Declarations]: (owner: OwnerOfPart<Declarations[PartName]>) => void }[keyof Declarations] extends
        (owner: infer OwnerType) => void
        ? OwnerType
        : never;
