import { describe, expect, test } from "bun:test";

import { AggregateRepository, idPrimaryKey, softDeletes, table, TableRepository, text } from "@voltis/modules/Database/main";
import { AggregateRoot } from "@voltis/modules/Domain/AggregateRoot";
import { Identity } from "@voltis/modules/Domain/Identity";
import type { MutableRow } from "@voltis/modules/Database/main";
import type { InferInsert } from "@voltis/modules/Database/Schema/Types/InferInsert";
import type { InferRow } from "@voltis/modules/Database/Schema/Types/InferRow";

/**
 * How a repository's soft-delete verbs are typed. `restore()` and
 * `onlyTrashed()` compile only over a table declared with the
 * `softDeletes` option, on both tiers, inside a repository's own
 * methods too, and so does a repository query's `onlyTrashed()`, since
 * every row of any other table is live; `withTrashed()`, `remove()` and
 * `hardDelete()` compile over any table. The views keep the
 * repository's own type.
 *
 * The teeth are in `bun run typecheck`: the runtime test at the bottom
 * only proves the file loaded.
 */

type Equal<Left, Right> =
    (<Probe>() => Probe extends Left ? 1 : 2) extends (<Probe>() => Probe extends Right ? 1 : 2) ? true : false;
type Expect<Condition extends true> = Condition;

const posts = table("posts", { id: idPrimaryKey(), title: text(), ...softDeletes() }, { softDeletes: true });
const tags = table("tags", { id: idPrimaryKey(), label: text() });

class PostRepository extends TableRepository<typeof posts>
{
    protected readonly table = posts;

    public async restoreById(id: number): Promise<void>
    {
        const post = await this.onlyTrashed().findOrFail(id);

        this.restore(post);
    }
}

class TagRepository extends TableRepository<typeof tags>
{
    protected readonly table = tags;
}

class Post extends AggregateRoot<number>
{
    public static reconstitute(id: number): Post
    {
        return new Post(Identity.of(id));
    }
}

class Tag extends AggregateRoot<number>
{
    public static reconstitute(id: number): Tag
    {
        return new Tag(Identity.of(id));
    }
}

class PostAggregateRepository extends AggregateRepository<typeof posts, Post>
{
    protected readonly table = posts;

    protected toDomain(row: InferRow<typeof posts>): Post
    {
        return Post.reconstitute(row.id);
    }

    protected toRow(_post: Post): InferInsert<typeof posts>
    {
        return { title: "T" };
    }
}

class TagAggregateRepository extends AggregateRepository<typeof tags, Tag>
{
    protected readonly table = tags;

    protected toDomain(row: InferRow<typeof tags>): Tag
    {
        return Tag.reconstitute(row.id);
    }

    protected toRow(_tag: Tag): InferInsert<typeof tags>
    {
        return { label: "L" };
    }
}

declare const postRepository: PostRepository;
declare const tagRepository: TagRepository;
declare const postAggregates: PostAggregateRepository;
declare const tagAggregates: TagAggregateRepository;
declare const post: MutableRow<typeof posts>;
declare const tag: MutableRow<typeof tags>;
declare const postAggregate: Post;
declare const tagAggregate: Tag;

async function softDeleteShapes(): Promise<void>
{
    const retired = await postRepository.onlyTrashed().find(1);
    const included = await postRepository.withTrashed().findMany([1, 2]);
    const retiredByQuery = await postRepository.query().onlyTrashed().get();

    postRepository.restore(post);
    postRepository.remove(post);
    postRepository.hardDelete(post);
    postAggregates.restore(postAggregate);
    postAggregates.hardDelete(postAggregate);

    // A table without the option still takes the verbs that make sense for it.
    tagRepository.remove(tag);
    tagRepository.hardDelete(tag);
    tagAggregates.hardDelete(tagAggregate);

    type _Shapes = [
        Expect<Equal<ReturnType<typeof postRepository.onlyTrashed>, PostRepository>>,
        Expect<Equal<ReturnType<typeof tagRepository.withTrashed>, TagRepository>>,
        Expect<Equal<typeof retired, MutableRow<typeof posts> | null>>,
        Expect<Equal<typeof included, readonly MutableRow<typeof posts>[]>>,
        Expect<Equal<typeof retiredByQuery, readonly MutableRow<typeof posts>[]>>,
    ];

    const shapesHold: _Shapes = [true, true, true, true, true];

    void shapesHold;
}

function refusedSoftDeleteVerbs(): void
{
    // @ts-expect-error — every row of a table without the softDeletes option is live, so none can be restored
    tagRepository.restore(tag);
    // @ts-expect-error — nor read as retired
    void tagRepository.onlyTrashed();
    // @ts-expect-error — the aggregate tier refuses it too
    tagAggregates.restore(tagAggregate);
    // @ts-expect-error — and onlyTrashed() on it
    void tagAggregates.onlyTrashed();
    // @ts-expect-error — a query of the table refuses it too
    void tagRepository.query().onlyTrashed();
    // @ts-expect-error — and an aggregate repository's query
    void tagAggregates.query().onlyTrashed();
}

describe("the repositories' soft-delete typing", () => {
    test("every compile-time pin above is enforced by the type checker, not by this runtime pass", () => {
        // Bun erases types, so this case only proves the module loaded.
        // `bun run typecheck` is what enforces the pins.
        expect([typeof softDeleteShapes, typeof refusedSoftDeleteVerbs]).toEqual(["function", "function"]);
    });
});
