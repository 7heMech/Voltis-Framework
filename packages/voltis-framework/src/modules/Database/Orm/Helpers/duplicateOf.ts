import type { DuplicateTranslation } from "@voltis/modules/Database/Orm/Types/DuplicateTranslation";

/** A column a duplicate translation names: one of the repository's table's. */
type DuplicateColumn = { readonly $table: string; readonly $column: string };

/**
 * Declares, for a repository's `duplicates`, the unique key whose
 * violation becomes the application's own error: when a commit's write
 * of an object fails because a unique constraint, unique index or
 * primary key covering exactly these columns already holds its values,
 * the commit throws what `translate` returns for that object, with the
 * violation as its `cause`. A table with translations inserts one row
 * per statement, so the violation names the object that caused it.
 *
 * ```ts
 * protected override readonly duplicates = [
 *     duplicateOf(users.email, (user: User) => new EmailAlreadyTakenException(user.getEmail())),
 * ];
 * ```
 */
export function duplicateOf<EntityType extends object>(
    columns: DuplicateColumn | readonly DuplicateColumn[],
    translate: (entity: EntityType) => Error
): DuplicateTranslation<EntityType>
{
    return { columns: Array.isArray(columns) ? columns : [columns as DuplicateColumn], translate: translate };
}
