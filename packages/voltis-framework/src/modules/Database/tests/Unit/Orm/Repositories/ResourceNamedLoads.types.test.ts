import { describe, expect, test } from "bun:test";

import {
    belongsTo,
    foreignId,
    hasMany,
    idPrimaryKey,
    relations,
    table,
    TableRepository,
    text,
} from "@voltis/modules/Database/main";
import { Resource } from "@voltis/modules/Http/main";
import type { ReferencedColumn } from "@voltis/modules/Database/main";

/**
 * A resource typed to a named load — the row a repository method's
 * `with()` hands back — takes rows loaded that way, one at a time, as a
 * list or as a page, and refuses a row loaded without the relations it
 * reads, or with only some of them, and a page of such rows. So a
 * resource that reads a relation can never be handed a row whose
 * relation was not loaded. The types are imported from the barrels, as
 * userland names them.
 *
 * The teeth are in `bun run typecheck`: the runtime test at the bottom
 * only proves the file loaded.
 */

const users = table("users", { id: idPrimaryKey(), name: text() });
const posts = table("posts", {
    id: idPrimaryKey(),
    title: text(),
    authorId: foreignId((): ReferencedColumn => users.id),
});
const comments = table("comments", {
    id: idPrimaryKey(),
    postId: foreignId((): ReferencedColumn => posts.id),
    body: text(),
});

class PostRepository extends TableRepository<typeof posts>
{
    protected readonly table = posts;

    public readonly relations = relations(posts, {
        author: belongsTo(users, posts.authorId),
        comments: hasMany(comments),
    });

    /** A named load: a post for its own page, with its author and its comments. */
    public async findForShowPage(id: number)
    {
        return await this.with(this.relations.author, this.relations.comments).findOrFail(id);
    }

    /** The same load, a page at a time. */
    public async pageForIndex()
    {
        return await this.query().with(this.relations.author, this.relations.comments).paginate({ size: 20 });
    }
}

type PostForShowPage = Awaited<ReturnType<PostRepository["findForShowPage"]>>;

class PostShowResource extends Resource<PostForShowPage>
{
    public toJson(post: PostForShowPage)
    {
        return {
            id: post.id,
            title: post.title,
            author: post.author.name,
            comments: post.comments.map((comment) => comment.body),
        };
    }
}

declare const postRepository: PostRepository;

async function namedLoadsThroughResources(): Promise<void>
{
    const shown = await postRepository.findForShowPage(1);
    const indexPage = await postRepository.pageForIndex();
    const bare = await postRepository.findOrFail(1);
    const authorOnly = await postRepository.with(postRepository.relations.author).findOrFail(1);
    const barePage = await postRepository.query().paginate({ size: 20 });

    // The named load, as one row, a list and a page.
    void PostShowResource.make(shown);
    void PostShowResource.collection([shown]);
    void PostShowResource.page(indexPage);

    // @ts-expect-error — a row loaded without the relations the resource reads
    void PostShowResource.make(bare);
    // @ts-expect-error — nor with only some of them: this one lacks its comments
    void PostShowResource.make(authorOnly);
    // @ts-expect-error — a list of such rows
    void PostShowResource.collection([bare]);
    // @ts-expect-error — a page of bare rows lacks the relations a loaded row carries
    void PostShowResource.page(barePage);
}

describe("resources typed to a named load", () => {
    test("every compile-time pin above is enforced by the type checker, not by this runtime pass", () => {
        // Bun erases types, so this case only proves the module loaded.
        // `bun run typecheck` is what enforces the pins.
        expect(typeof namedLoadsThroughResources).toBe("function");
    });
});
