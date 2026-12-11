import { readConstructorName } from "#voltis/modules/ExceptionHandling/readConstructorName";
import { AsyncResourceOutputError } from "#voltis/modules/Http/Resources/Errors/AsyncResourceOutputError";
import { ResourceInvocationError } from "#voltis/modules/Http/Resources/Errors/ResourceInvocationError";
import type { MappablePage } from "#voltis/modules/Http/Resources/Types/MappablePage";
import type {
    ResourceConstructor,
    ResourceInput,
    ResourceOutput,
} from "#voltis/modules/Http/Resources/Types/ResourceConstructor";
import type { SynchronousToJson } from "#voltis/modules/Http/Resources/Types/SynchronousToJson";

/**
 * The base for API resources: a class that decides exactly what one
 * value looks like in a response.
 *
 * A row or entity handed straight to `response.json()` sends every
 * column, password hashes and decrypted columns included, and drops a
 * relation nobody loaded without a word. A resource whitelists the
 * output: its `toJson` builds a fresh plain object holding only the
 * fields it names, which also keeps cycles between loaded objects out
 * of the response. And it is typed to the exact loaded shape, so a
 * forgotten `with()` is a compile error where the response is built.
 *
 *     export class PostResource extends Resource<PostForShow>
 *     {
 *         public toJson(post: PostForShow)
 *         {
 *             return { id: post.id, title: post.title, author: UserResource.make(post.author) };
 *         }
 *     }
 *
 *     return context.response.json(PostResource.make(post));          // one
 *     return context.response.json(PostResource.collection(posts));   // a list
 *     return context.response.json(PostResource.page(page));          // a page, envelope kept
 *
 * The output type is inferred from `toJson`, so a resource nested
 * inside another stays fully typed.
 *
 * `toJson` is synchronous: a resource shapes values it already holds.
 * One that returns a promise is a compile error on `make()`,
 * `collection()` and `page()` wherever its return type shows the
 * promise, and an `AsyncResourceOutputError` when they run.
 */
export abstract class Resource<InputType>
{
    /**
     * Shapes one input into its JSON-ready form, synchronously.
     * Implement it, and call `make()`, `collection()` or `page()`
     * rather than this.
     *
     * It is public because those static methods infer their output
     * type from it, and TypeScript cannot read a protected member's
     * type through a generic. Calling it directly skips what `make()`
     * adds around it: passing `null` through, and refusing a promise or
     * other thenable it returns with `AsyncResourceOutputError`.
     */
    public abstract toJson(input: InputType): unknown;

    /**
     * Shapes one value, or passes `null` through, so a nullable
     * relation needs no branch: `UserResource.make(post.editor)`.
     */
    public static make<ResourceType extends Resource<unknown>>(
        this: ResourceConstructor<ResourceType> & SynchronousToJson<ResourceType>,
        input: ResourceInput<ResourceType>
    ): ResourceOutput<ResourceType>;
    public static make<ResourceType extends Resource<unknown>>(
        this: ResourceConstructor<ResourceType> & SynchronousToJson<ResourceType>,
        input: ResourceInput<ResourceType> | null
    ): ResourceOutput<ResourceType> | null;
    public static make(this: unknown, input: unknown): unknown
    {
        const resource = Resource.instantiate(this);

        if (input === null)
        {
            return null;
        }

        return Resource.requireSynchronousOutput(resource, resource.toJson(input));
    }

    /**
     * Shapes every value in a list.
     */
    public static collection<ResourceType extends Resource<unknown>>(
        this: ResourceConstructor<ResourceType> & SynchronousToJson<ResourceType>,
        inputs: readonly ResourceInput<ResourceType>[]
    ): ResourceOutput<ResourceType>[]
    {
        const resource = Resource.instantiate(this);

        // The base types `toJson` as returning `unknown`; the subclass's
        // inferred return is what ResourceOutput reads.
        return inputs.map(
            (input) => Resource.requireSynchronousOutput(resource, resource.toJson(input)) as ResourceOutput<ResourceType>
        );
    }

    /**
     * Shapes every row of a query-builder page through its
     * `through()`, so the page keeps its own JSON envelope: the meta
     * and links stay exactly as the paginator built them.
     *
     * The page's rows are checked against this resource's input. The
     * result is typed loosely, as the same page class over `unknown`
     * rows, because the Http module may not name the Pagination
     * module's types; it serialises the same either way.
     */
    public static page<
        ResourceType extends Resource<unknown>,
        PageType extends MappablePage<ResourceInput<ResourceType>>,
    >(
        this: ResourceConstructor<ResourceType> & SynchronousToJson<ResourceType>,
        page: PageType
    ): ReturnType<PageType["through"]>
    {
        const resource = Resource.instantiate(this);

        return page.through(
            (item) => Resource.requireSynchronousOutput(resource, resource.toJson(item))
        ) as ReturnType<PageType["through"]>;
    }

    /**
     * The output `resource`'s `toJson` returned, refused when it is a
     * promise or another thenable: one would reach the response as
     * `{}`, dropping every field.
     */
    private static requireSynchronousOutput(resource: Resource<unknown>, output: unknown): unknown
    {
        if (Resource.isPromiseLike(output))
        {
            throw new AsyncResourceOutputError(readConstructorName(resource.constructor));
        }

        return output;
    }

    /** Whether `value` is a promise or another thenable: an object or function with a callable `then`. */
    private static isPromiseLike(value: unknown): value is PromiseLike<unknown>
    {
        if ((typeof value !== "object" || value === null) && typeof value !== "function")
        {
            return false;
        }

        return typeof (value as { then?: unknown }).then === "function";
    }

    /**
     * The resource instance behind a static call. `this` is the
     * subclass when the call is written `PostResource.make(...)`, but
     * not when `make` is passed as a callback, which detaches it, nor
     * on the abstract base, which has no `toJson` — both fail loud
     * here instead of with an opaque `TypeError`.
     */
    private static instantiate(target: unknown): Resource<unknown>
    {
        if (typeof target !== "function" || (target.prototype instanceof Resource) === false)
        {
            throw new ResourceInvocationError();
        }

        return new (target as ResourceConstructor<Resource<unknown>>)();
    }
}
