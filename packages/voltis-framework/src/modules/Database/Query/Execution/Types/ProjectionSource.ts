/**
 * One source of a NESTED projection: the alias its rows nest under,
 * whether the join made it nullable, and the internal aliases of its
 * key cells — the primary key when it has one, every column when it
 * has none — which the nested-null rule reads: a nullable source whose
 * key cells are all NULL becomes `null` as a whole.
 */
export type ProjectionSource = {
    readonly alias: string;
    readonly nullable: boolean;
    readonly keyAliases: readonly string[];
};
