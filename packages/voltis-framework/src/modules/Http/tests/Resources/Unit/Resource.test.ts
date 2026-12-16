import { describe, expect, test } from "bun:test";

import {
    AsyncResourceOutputError,
    Resource,
    ResourceError,
    ResourceInvocationError,
} from "#voltis/modules/Http/main";
import { FailureCapture } from "#voltis/modules/Testing/Internal/Assertions/FailureCapture";

type Post = { readonly id: number; readonly title: string };
type Author = { readonly name: string };
type PostWithPeople = Post & { readonly author: Author; readonly editor: Author | null };

const firstPost: Post = { id: 1, title: "Hello" };
const secondPost: Post = { id: 2, title: "Again" };

class PostResource extends Resource<Post>
{
    public toJson(post: Post)
    {
        return { id: post.id, title: post.title };
    }
}

class AuthorResource extends Resource<Author>
{
    public toJson(author: Author)
    {
        return { name: author.name };
    }
}

/** One resource nested inside another, with a nullable relation passed straight to make(). */
class PostWithPeopleResource extends Resource<PostWithPeople>
{
    public toJson(post: PostWithPeople)
    {
        return { id: post.id, author: AuthorResource.make(post.author), editor: AuthorResource.make(post.editor) };
    }
}

/** A resource extending another, which shapes as its parent does. */
class FeaturedPostResource extends PostResource
{
}

/** Its return type shows the promise, so the compile-time refusal fires too; the cases below pin the run-time one behind it. */
class AsyncPostResource extends Resource<Post>
{
    public async toJson(post: Post)
    {
        return { id: post.id, title: post.title };
    }
}

/** Its return type hides the promise, which only the run-time refusal can see. */
class HiddenPromisePostResource extends Resource<Post>
{
    public toJson(post: Post): unknown
    {
        return Promise.resolve({ id: post.id });
    }
}

/** A minified class name says nothing, so the error names a resource by its displayName when it declares one. */
class MinifiedNameResource extends Resource<Post>
{
    public static readonly displayName: string = "PostSummaryResource";

    public toJson(post: Post): unknown
    {
        return Promise.resolve({ id: post.id });
    }
}

/** A callable thenable, which the promise spec allows, hidden behind `unknown` as above. */
class CallableThenableResource extends Resource<Post>
{
    public toJson(post: Post): unknown
    {
        const callable = function(): number
        {
            return post.id;
        };

        return Object.assign(callable, { then: function(): void {} });
    }
}

/** An output that merely has a `then` field: not a thenable, so it is shaped as usual. */
class ScheduledPostResource extends Resource<Post>
{
    public toJson(post: Post)
    {
        return { id: post.id, then: "tomorrow" };
    }
}

/** A resource whose output is whatever its input holds, so a case can hand it an output that is no object. */
class OutputPassingResource extends Resource<{ readonly output: unknown }>
{
    public toJson(input: { readonly output: unknown }): unknown
    {
        return input.output;
    }
}

/** A page with the query builder's `through()`, as `page()` reads it. */
function pageOf(rows: readonly Post[])
{
    return {
        through: function<Mapped>(mapper: (item: Post, index: number) => Mapped): { data: Mapped[] }
        {
            return { data: rows.map(mapper) };
        },
    };
}

function expectedMessageFor(resourceName: string): string
{
    return (
        `${resourceName}.toJson() returned a promise, which a response would send as {}. A resource ` +
        "shapes values it already holds: resolve anything asynchronous, such as a signed URL or a lookup, " +
        "before calling make(), collection() or page(), and pass it in with the input."
    );
}

describe("Resource", () => {
    describe("a toJson() that returns a promise is refused, rather than its fields reaching the response as {}", () => {
        test("make() throws AsyncResourceOutputError, naming the resource and the fix", () => {
            // @ts-expect-error — the compile-time refusal; this case pins the run-time one behind it
            const refusal = FailureCapture.thrown(() => AsyncPostResource.make(firstPost), AsyncResourceOutputError);

            expect(refusal.code).toBe("http-resource-async-output");
            expect(refusal.name).toBe("AsyncResourceOutputError");
            expect(refusal.resourceName).toBe("AsyncPostResource");
            expect(refusal.message).toBe(expectedMessageFor("AsyncPostResource"));
        });

        test("collection() throws it at the first input, so no list of promises is handed back", () => {
            // @ts-expect-error — the compile-time refusal; this case pins the run-time one behind it
            const refusal = FailureCapture.thrown(() => AsyncPostResource.collection([firstPost, secondPost]), AsyncResourceOutputError);

            expect(refusal.resourceName).toBe("AsyncPostResource");
        });

        test("page() throws it from inside the page's through(), so no page of promises is handed back", () => {
            // @ts-expect-error — the compile-time refusal; this case pins the run-time one behind it
            const refusal = FailureCapture.thrown(() => AsyncPostResource.page(pageOf([firstPost])), AsyncResourceOutputError);

            expect(refusal.resourceName).toBe("AsyncPostResource");
        });

        test("a promise the return type hides is refused too, at run time, where the compile-time refusal cannot see it", () => {
            const refusal = FailureCapture.thrown(() => HiddenPromisePostResource.make(firstPost), AsyncResourceOutputError);

            expect(refusal.message).toBe(expectedMessageFor("HiddenPromisePostResource"));
        });

        test("a callable thenable is refused like a promise, since the promise spec allows a thenable to be a function", () => {
            FailureCapture.thrown(() => CallableThenableResource.make(firstPost), AsyncResourceOutputError);
        });

        test("the error names a resource by the displayName it declares, which survives minification where its class name does not", () => {
            const refusal = FailureCapture.thrown(() => MinifiedNameResource.make(firstPost), AsyncResourceOutputError);

            expect(refusal.resourceName).toBe("PostSummaryResource");
            expect(refusal.message).toBe(expectedMessageFor("PostSummaryResource"));
        });
    });

    describe("synchronous resources are unaffected", () => {
        test("make(), collection() and page() shape a synchronous resource's inputs as before", () => {
            expect(PostResource.make(firstPost)).toEqual({ id: 1, title: "Hello" });
            expect(PostResource.make(null)).toBeNull();
            expect(PostResource.collection([firstPost, secondPost])).toEqual([
                { id: 1, title: "Hello" },
                { id: 2, title: "Again" },
            ]);
            expect(PostResource.page(pageOf([secondPost]))).toEqual({ data: [{ id: 2, title: "Again" }] });
        });

        test("an output with a then field that is not a function is no thenable, so it is shaped as it is", () => {
            expect(ScheduledPostResource.make(firstPost)).toEqual({ id: 1, then: "tomorrow" });
        });

        test.each([
            ["a string", "Hello"],
            ["a number", 1],
            ["null", null],
            ["undefined", undefined],
        ])("an output that is %s is handed back as it is, since only an object or a function can be a thenable", (_kind, output) => {
            expect(OutputPassingResource.make({ output })).toBe(output);
        });

        test("a string output is no thenable even when String.prototype carries a callable then, since a promise adopts only an object or a function", () => {
            Object.defineProperty(String.prototype, "then", { value: function(): void {}, configurable: true, writable: true });

            try
            {
                expect(OutputPassingResource.make({ output: "Hello" })).toBe("Hello");
            }
            finally
            {
                delete (String.prototype as { then?: unknown }).then;
            }

            expect(Object.hasOwn(String.prototype, "then")).toBe(false);
        });

        test("collection() of an empty list is an empty list, and toJson() never runs", () => {
            expect(HiddenPromisePostResource.collection([])).toEqual([]);
        });

        test("a resource nested inside another's toJson() shapes its part, and passes a null relation through", () => {
            const post: PostWithPeople = { id: 3, title: "Nested", author: { name: "Ada" }, editor: null };

            expect(PostWithPeopleResource.make(post)).toEqual({ id: 3, author: { name: "Ada" }, editor: null });
        });

        test("a resource extending another shapes as its parent does", () => {
            expect(FeaturedPostResource.collection([firstPost])).toEqual([{ id: 1, title: "Hello" }]);
        });

        test("each output is a fresh object, so shaping the same input twice shares nothing", () => {
            const first = PostResource.make(firstPost);
            const second = PostResource.make(firstPost);

            expect(first).toEqual(second);
            expect(first).not.toBe(second);
        });
    });

    describe("a static method run without a resource class is refused, naming the call that keeps the class", () => {
        test("make passed as a callback to map() loses its class, the usual way this happens, and one the types accept", () => {
            const refusal = FailureCapture.thrown(() => [firstPost].map(PostResource.make), ResourceInvocationError);

            expect(refusal.message).toContain("use UserResource.collection(items) for a list");
        });

        test("collection and page called detached are refused the same way", () => {
            const detachedCollection = PostResource.collection;
            const detachedPage = PostResource.page;

            // @ts-expect-error — called detached, the method loses its class
            FailureCapture.thrown(() => detachedCollection([firstPost]), ResourceInvocationError);
            // @ts-expect-error — called detached, the method loses its class
            FailureCapture.thrown(() => detachedPage(pageOf([firstPost])), ResourceInvocationError);
        });

        test("the abstract base has no toJson(), so each of its static methods is refused", () => {
            // @ts-expect-error — the abstract base is no resource class, which the types refuse too
            FailureCapture.thrown(() => Resource.make(firstPost), ResourceInvocationError);
            // @ts-expect-error — the abstract base is no resource class, which the types refuse too
            FailureCapture.thrown(() => Resource.collection([firstPost]), ResourceInvocationError);
            // @ts-expect-error — the abstract base is no resource class, which the types refuse too
            FailureCapture.thrown(() => Resource.page(pageOf([firstPost])), ResourceInvocationError);
        });

        test("a class that is no resource, bound by hand, is refused rather than constructed", () => {
            let constructions = 0;

            class NotAResource
            {
                public constructor()
                {
                    constructions += 1;
                }
            }

            FailureCapture.thrown(() => Reflect.apply(PostResource.make, NotAResource, [firstPost]), ResourceInvocationError);
            expect(constructions).toBe(0);
        });

        test("a null input to a detached make() is refused too, before the null is passed through", () => {
            const detachedMake = PostResource.make;

            // @ts-expect-error — called detached, the method loses its class
            FailureCapture.thrown(() => detachedMake(null), ResourceInvocationError);
        });
    });

    describe("the ResourceError family", () => {
        test("both resource errors are ResourceErrors, so one { exceptions: [ResourceError] } mapping handles either", () => {
            const detachedMake = PostResource.make;
            // @ts-expect-error — called detached, the method loses its class, which is the mistake this error names
            const invocationRefusal = FailureCapture.thrown(() => detachedMake(firstPost), ResourceInvocationError);
            const asyncRefusal = FailureCapture.thrown(() => HiddenPromisePostResource.make(firstPost), AsyncResourceOutputError);

            expect(invocationRefusal).toBeInstanceOf(ResourceError);
            expect(asyncRefusal).toBeInstanceOf(ResourceError);
            expect(invocationRefusal.code).toBe("http-resource-invocation");
        });
    });
});
