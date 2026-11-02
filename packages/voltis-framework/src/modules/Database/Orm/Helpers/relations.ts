import { RelationSet } from "@voltis/modules/Database/Orm/Relations/RelationSet";
import type { AnyTable } from "@voltis/modules/Database/Orm/Types/AnyTable";
import type { RelationDeclarationsFrom } from "@voltis/modules/Database/Orm/Types/RelationDeclarations";
import type { RelationNameRules } from "@voltis/modules/Database/Orm/Types/RelationNameRules";
import type { RelationsOf } from "@voltis/modules/Database/Orm/Types/RelationsOf";

/**
 * Declares a table repository's relations, for its `relations` field:
 * each relation starts from `owner`, the repository's table, and comes
 * back as a typed handle `with()` and `load()` take, with the
 * relations nested under it as its properties.
 *
 * ```ts
 * public readonly relations = relations(posts, {
 *     author: belongsTo(users, posts.authorId),
 *     comments: hasMany(comments, {
 *         author: belongsTo(users, comments.authorId),
 *     }),
 *     tags: belongsToMany(tags, postTags),
 * });
 * ```
 *
 * A relation may not take a handle's own names — `where`,
 * `withTrashed`, `onlyTrashed`, `exists` and `count` — start with `$`,
 * or take the name of a column of the table it hangs from.
 */
export function relations<OwnerTable extends AnyTable, Declarations extends RelationDeclarationsFrom<OwnerTable["$alias"]>>(
    owner: OwnerTable,
    declarations: Declarations & RelationNameRules<OwnerTable>
): RelationsOf<OwnerTable, Declarations>
{
    // The set defines a handle per declaration, under its name, which
    // is what the type names.
    return RelationSet.declare(owner, declarations) as RelationsOf<OwnerTable, Declarations>;
}
