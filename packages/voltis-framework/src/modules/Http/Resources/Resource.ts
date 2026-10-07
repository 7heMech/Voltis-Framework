import { ResourceInvocationError } from "@voltis/modules/Http/Resources/Errors/ResourceInvocationError";
import type { MappablePage } from "@voltis/modules/Http/Resources/Types/MappablePage";
import type {
    ResourceConstructor,
    ResourceInput,
    ResourceOutput,
} from "@voltis/modules/Http/Resources/Types/ResourceConstructor";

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
 */
export abstract class Resource<InputType>
{
    /**
     * Shapes one input into its JSON-ready form. Implement it, and
     * call `make()`, `collection()` or `page()` rather than this.
     *
     * It is public because those static methods infer their output
     * type from it, and TypeScript cannot read a protected member's
     * type through a generic. Calling it directly is harmless: it is
     * exactly what `make()` does.
     */
    public abstract toJson(input: InputType): unknown;

    /**
     * Shapes one value, or passes `null` through, so a nullable
     * relation needs no branch: `UserResource.make(post.editor)`.
     */
    public static make<ResourceType extends Resource<unknown>>(
        this: ResourceConstructor<ResourceType>,
        input: ResourceInput<ResourceType>
    ): ResourceOutput<ResourceType>;
    public static make<ResourceType extends Resource<unknown>>(
        this: ResourceConstructor<ResourceType>,
        input: ResourceInput<ResourceType> | null
    ): ResourceOutput<ResourceType> | null;
    public static make(this: unknown, input: unknown): unknown
    {
        const resource = Resource.instantiate(this);

        if (input === null)
        {
            return null;
        }

        return resource.toJson(input);
    }

    /**
     * Shapes every value in a list.
     */
    public static collection<ResourceType extends Resource<unknown>>(
        this: ResourceConstructor<ResourceType>,
        inputs: readonly ResourceInput<ResourceType>[]
    ): ResourceOutput<ResourceType>[]
    {
        const resource = Resource.instantiate(this);

        // The base types `toJson` as returning `unknown`; the subclass's
        // inferred return is what ResourceOutput reads.
        return inputs.map((input) => resource.toJson(input) as ResourceOutput<ResourceType>);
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
        this: ResourceConstructor<ResourceType>,
        page: PageType
    ): ReturnType<PageType["through"]>
    {
        const resource = Resource.instantiate(this);

        return page.through((item) => resource.toJson(item)) as ReturnType<PageType["through"]>;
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
