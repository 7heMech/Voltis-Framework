import type { RequestOwnership } from "#voltis/modules/Database/Orm/Types/RequestOwnership";

/**
 * What the value copier asks the unit of work about each object it
 * meets: how a request holds it, and a refusal of a row or an entity
 * the calling code may not use, before the copy keeps it.
 */
export type OwnedObjectLookup = {
    readonly ownershipOf: (candidate: object) => RequestOwnership;
    readonly requireUsable: (candidate: object) => void;
};
