import { describe, expect, test } from "bun:test";

import { Resource } from "#voltis/modules/Http/main";
import type { LinkedOffsetPage } from "#voltis/modules/Pagination/LinkedOffsetPage";
import type { LinkedPage } from "#voltis/modules/Pagination/LinkedPage";
import type { OffsetPage } from "#voltis/modules/Pagination/OffsetPage";
import type { Page } from "#voltis/modules/Pagination/Page";
import type { Equal, Expect } from "#voltis/modules/Testing/Internal/TypeScript/Types/TypeEquality";

/**
 * The compile-time refusal of an async `toJson()`: `make()`,
 * `collection()` and `page()` refuse a resource whose `toJson()`
 * return type includes a promise or another thenable, wherever they
 * are called, and accept one whose output is a plain value, `unknown`
 * or `any`, which show no promise and meet the run-time refusal
 * instead.
 *
 * The teeth are in `bun run typecheck`: the runtime test at the bottom
 * only proves the file loaded.
 */

type Post = { readonly id: number; readonly title: string; readonly author: Author };
type Author = { readonly name: string };
type BarePost = { readonly id: number; readonly title: string };

type PostPage = {
    readonly through: <Mapped>(mapper: (item: Post, index: number) => Mapped) => { data: Mapped[] };
};

class PostResource extends Resource<Post>
{
    public toJson(post: Post)
    {
        return { id: post.id, title: post.title };
    }
}

class AsyncPostResource extends Resource<Post>
{
    public async toJson(post: Post)
    {
        return { id: post.id };
    }
}

class SometimesAsyncPostResource extends Resource<Post>
{
    public toJson(post: Post)
    {
        return post.id > 0 ? { id: post.id } : Promise.resolve({ id: 0 });
    }
}

class ThenablePostResource extends Resource<Post>
{
    public toJson(post: Post): PromiseLike<{ id: number }>
    {
        return Promise.resolve({ id: post.id });
    }
}

class AsyncAuthorResource extends Resource<Author>
{
    public async toJson(author: Author)
    {
        return { name: author.name };
    }
}

class PostWithAuthorResource extends Resource<Post>
{
    public toJson(post: Post)
    {
        // @ts-expect-error — a nested async resource is refused where it is called, inside another's toJson()
        return { id: post.id, author: AsyncAuthorResource.make(post.author) };
    }
}

class ParsedPostResource extends Resource<Post>
{
    public toJson(post: Post)
    {
        // JSON.parse returns `any`, which shows no promise.
        return JSON.parse(JSON.stringify(post));
    }
}

class OpaquePostResource extends Resource<Post>
{
    public toJson(post: Post): unknown
    {
        return post;
    }
}

function refusedAtCompileTime(post: Post, page: PostPage): void
{
    // @ts-expect-error — an async toJson() is refused on make()
    AsyncPostResource.make(post);
    // @ts-expect-error — on make() with a nullable input too
    AsyncPostResource.make(null);
    // @ts-expect-error — on collection()
    AsyncPostResource.collection([post]);
    // @ts-expect-error — and on page()
    AsyncPostResource.page(page);
    // @ts-expect-error — a return type that is a promise only sometimes is refused too
    SometimesAsyncPostResource.make(post);
    // @ts-expect-error — as is any thenable, not only a Promise
    ThenablePostResource.collection([post]);
}

function acceptedAtCompileTime(post: Post, page: PostPage): void
{
    const shaped: { id: number; title: string } = PostResource.make(post);
    const listed: { id: number; title: string }[] = PostResource.collection([post]);
    const paged: { data: unknown[] } = PostResource.page(page);
    const nested = PostWithAuthorResource.make(post);
    const parsed = ParsedPostResource.make(post);
    const opaque: unknown = OpaquePostResource.make(post);

    void [shaped, listed, paged, nested, parsed, opaque];
}

/**
 * The real page classes through `page()`: each comes back as the same
 * class over `unknown` rows, since the Http module may not name the
 * Pagination module's row types, and a page whose rows are not the
 * resource's input is refused: rows of another type, and bare rows
 * through a resource typed to a loaded shape.
 */
function realPagesAtCompileTime(
    keysetPage: Page<Post>,
    linkedPage: LinkedPage<Post>,
    offsetPage: OffsetPage<Post>,
    linkedOffsetPage: LinkedOffsetPage<Post>,
    pageOfAuthors: Page<Author>,
    pageOfBarePosts: Page<BarePost>
): void
{
    const shapedKeyset = PostResource.page(keysetPage);
    const shapedLinked = PostResource.page(linkedPage);
    const shapedOffset = PostResource.page(offsetPage);
    const shapedLinkedOffset = PostResource.page(linkedOffsetPage);

    type _Pins = [
        Expect<Equal<typeof shapedKeyset, Page<unknown>>>,
        Expect<Equal<typeof shapedLinked, LinkedPage<unknown>>>,
        Expect<Equal<typeof shapedOffset, OffsetPage<unknown>>>,
        Expect<Equal<typeof shapedLinkedOffset, LinkedOffsetPage<unknown>>>,
    ];

    const pinned: _Pins | null = null;

    // @ts-expect-error — a page of authors is no page of posts
    PostResource.page(pageOfAuthors);
    // @ts-expect-error — nor is a page of bare rows a page of loaded ones: they lack the author a loaded post carries
    PostResource.page(pageOfBarePosts);

    void pinned;
}

describe("the compile-time refusal of an async toJson()", () => {
    test("every compile-time pin above is enforced by the type checker, not by this runtime pass", () => {
        // Bun erases types, so this case only proves the module loaded.
        // `bun run typecheck` is what enforces the pins.
        expect([typeof refusedAtCompileTime, typeof acceptedAtCompileTime, typeof realPagesAtCompileTime]).toEqual(["function", "function", "function"]);
    });
});
