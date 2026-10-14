/**
 * Where a new part's via cell comes from when its owner is new too and
 * the database generates the owner's key: the owner, whose INSERT in the
 * same commit returns that key, and the two columns involved.
 */
export type ParentLink = {
    readonly owner: object;

    /** The part table's foreign key to its owner, by property name. */
    readonly viaPropertyName: string;

    /** The owner's one key column, by property name. */
    readonly ownerKeyPropertyName: string;
};
