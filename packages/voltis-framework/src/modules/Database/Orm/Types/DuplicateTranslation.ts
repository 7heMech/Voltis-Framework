/**
 * One entry of a repository's `duplicates` declaration: the columns a
 * unique violation must cover exactly, named by table alias and column
 * property, and the factory that turns the violation into the
 * application's own error for the object being written.
 */
export type DuplicateTranslation<EntityType extends object> = {
    readonly columns: readonly { readonly $table: string; readonly $column: string }[];
    readonly translate: (entity: EntityType) => Error;
};
