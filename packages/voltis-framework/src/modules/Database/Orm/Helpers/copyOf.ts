import { UnitOfWorkState } from "@voltis/modules/Database/Orm/UnitOfWork/UnitOfWorkState";

/**
 * A copy of a row, or of anything read off one, that belongs to no
 * request, the keys and members of its collections aside, so it can be
 * read anywhere and at any time: the way to hand a request's data to a
 * cache, or to code that runs after the request. Plain objects and
 * arrays are copied at any depth — a loaded relation's rows, a jsonb
 * document, a list cell — and so are bytes, a `Date`, and a `Map` or a
 * `Set`: the collection is copied with a `Map`'s values, while a
 * `Map`'s keys and a `Set`'s members are kept as they are, since a
 * collection finds them by identity. Any other instance, such as a
 * temporal value or a value object, is kept as it is, since the
 * framework treats those as immutable. A cycle through loaded relations
 * stays a cycle in the copy. A spread copies one level only, keeping
 * the documents and relation rows it holds their request's own, and
 * `structuredClone()` refuses an object the ORM hands out.
 *
 * The copy is made in the row's own request, the only one that may read
 * it, and is a plain object no unit of work tracks: staging it is
 * refused. An entity a repository loaded, or one built, inside a live
 * request scope is refused with `UncopyableEntityError`, since a copy
 * of its fields would not be the entity: hand its data on as a DTO. An
 * entity loaded or built outside any request scope, or built in a
 * scope that has ended, is handed back as it is, as any other instance
 * is.
 *
 * ```ts
 * const post = await this.posts.findOrFail(id);
 *
 * cache.set(post.id, copyOf(post));
 * ```
 */
export function copyOf<ValueType extends object>(value: ValueType): ValueType
{
    return UnitOfWorkState.copyOut(value);
}
