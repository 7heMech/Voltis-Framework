/**
 * What an `ownsOne()` part's `children` returns: the one part the owner
 * holds, or `null` when it holds none. A list resolves to a message
 * instead, so an `ownsOne()` declared over a collection is refused
 * where `children` returns it, in words. The part type is still read
 * from `children`, so `toDomain` and `toRow` are refused after it.
 */
export type OnePartOrNull<PartType> = PartType extends readonly unknown[]
    ? "ownsOne() holds one part or none: return that part, or null, from children(), or declare the part with ownsMany()"
    : PartType | null;
