import type { OwnedPart } from "@voltis/modules/Database/Orm/Parts/OwnedPart";
import type { AnyTable } from "@voltis/modules/Database/Orm/Types/AnyTable";

/** What one declared part loads as: an array, or one part or `null`. */
type PartValueOf<Declaration> =
    Declaration extends OwnedPart<never, AnyTable, infer PartType, "many">
        ? PartType[]
        : Declaration extends OwnedPart<never, AnyTable, infer PartType, "one">
            ? PartType | null
            : never;

/**
 * What a set of part declarations loads as, by name — the parts object
 * a `toDomain()` receives: `{ lines: ownsMany(...) }` loads as
 * `{ readonly lines: OrderLine[] }`.
 */
export type PartsOf<Declarations> = {
    readonly [PartName in keyof Declarations]: PartValueOf<Declarations[PartName]>;
};
