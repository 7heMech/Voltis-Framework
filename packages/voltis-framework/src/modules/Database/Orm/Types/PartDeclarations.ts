import type { OwnedPart } from "@voltis/modules/Database/Orm/Parts/OwnedPart";
import type { AnyTable } from "@voltis/modules/Database/Orm/Types/AnyTable";
import type { PartCardinality } from "@voltis/modules/Database/Orm/Types/PartCardinality";

/**
 * Any `ownsMany()` / `ownsOne()` declaration, whatever owns it and
 * whatever it holds.
 */
export type AnyOwnedPart = OwnedPart<never, AnyTable, object, PartCardinality>;

/** The parts something owns, by name: `{ lines: ownsMany(...) }`. */
export type PartDeclarations = { readonly [partName: string]: AnyOwnedPart };

/**
 * Part declarations whose `children` read an owner of `OwnerType`: the
 * parts a part of that type may nest.
 */
export type PartDeclarationsOf<OwnerType extends object> = {
    readonly [partName: string]: OwnedPart<OwnerType, AnyTable, object, PartCardinality>;
};
