import { describe, expect, test } from "bun:test";

import {
    AsyncResourceOutputError,
    Resource,
    ResourceError,
    ResourceInvocationError,
} from "@voltis/modules/Http/main";

type Post = { readonly id: number; readonly title: string };

const firstPost: Post = { id: 1, title: "Hello" };
const secondPost: Post = { id: 2, title: "Again" };

class PostResource extends Resource<Post>
{
    public toJson(post: Post)
    {
        return { id: post.id, title: post.title };
    }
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

/** The error `shape` throws, failing the test when it throws none. */
function refusalOf(shape: () => unknown): unknown
{
    try
    {
        shape();
    }
    catch (error)
    {
        return error;
    }

    throw new Error("Expected the resource call to throw, but it returned.");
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
            const refusal = refusalOf(() => AsyncPostResource.make(firstPost));

            expect(refusal).toBeInstanceOf(AsyncResourceOutputError);
            expect((refusal as AsyncResourceOutputError).code).toBe("http-resource-async-output");
            expect((refusal as AsyncResourceOutputError).name).toBe("AsyncResourceOutputError");
            expect((refusal as AsyncResourceOutputError).resourceName).toBe("AsyncPostResource");
            expect((refusal as AsyncResourceOutputError).message).toBe(expectedMessageFor("AsyncPostResource"));
        });

        test("collection() throws it at the first input, so no list of promises is handed back", () => {
            // @ts-expect-error — the compile-time refusal; this case pins the run-time one behind it
            const refusal = refusalOf(() => AsyncPostResource.collection([firstPost, secondPost]));

            expect(refusal).toBeInstanceOf(AsyncResourceOutputError);
            expect((refusal as AsyncResourceOutputError).resourceName).toBe("AsyncPostResource");
        });

        test("page() throws it from inside the page's through(), so no page of promises is handed back", () => {
            // @ts-expect-error — the compile-time refusal; this case pins the run-time one behind it
            const refusal = refusalOf(() => AsyncPostResource.page(pageOf([firstPost])));

            expect(refusal).toBeInstanceOf(AsyncResourceOutputError);
            expect((refusal as AsyncResourceOutputError).resourceName).toBe("AsyncPostResource");
        });

        test("a promise the return type hides is refused too, at run time, where the compile-time refusal cannot see it", () => {
            const refusal = refusalOf(() => HiddenPromisePostResource.make(firstPost));

            expect(refusal).toBeInstanceOf(AsyncResourceOutputError);
            expect((refusal as AsyncResourceOutputError).message).toBe(expectedMessageFor("HiddenPromisePostResource"));
        });

        test("a callable thenable is refused like a promise, since the promise spec allows a thenable to be a function", () => {
            expect(refusalOf(() => CallableThenableResource.make(firstPost))).toBeInstanceOf(AsyncResourceOutputError);
        });

        test("the error names a resource by the displayName it declares, which survives minification where its class name does not", () => {
            const refusal = refusalOf(() => MinifiedNameResource.make(firstPost));

            expect((refusal as AsyncResourceOutputError).resourceName).toBe("PostSummaryResource");
            expect((refusal as AsyncResourceOutputError).message).toBe(expectedMessageFor("PostSummaryResource"));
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
    });

    describe("the ResourceError family", () => {
        test("both resource errors are ResourceErrors, so one { exceptions: [ResourceError] } mapping handles either", () => {
            const detachedMake = PostResource.make;
            // @ts-expect-error — called detached, the method loses its class, which is the mistake this error names
            const invocationRefusal = refusalOf(() => detachedMake(firstPost));
            const asyncRefusal = refusalOf(() => HiddenPromisePostResource.make(firstPost));

            expect(invocationRefusal).toBeInstanceOf(ResourceInvocationError);
            expect(invocationRefusal).toBeInstanceOf(ResourceError);
            expect(asyncRefusal).toBeInstanceOf(ResourceError);
            expect((invocationRefusal as ResourceInvocationError).code).toBe("http-resource-invocation");
        });
    });
});
