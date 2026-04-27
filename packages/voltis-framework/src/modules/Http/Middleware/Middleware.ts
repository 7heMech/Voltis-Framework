import type { Context } from "@voltis/modules/Http/Context";
import type { HttpResponse } from "@voltis/modules/Http/HttpResponse";
import type { MiddlewareContract } from "@voltis/modules/Http/Middleware/Contracts/MiddlewareContract";
import type { MiddlewareNext } from "@voltis/modules/Http/Middleware/Types/MiddlewareNext";
import type {
    BoundMiddlewareReference,
    MiddlewareClass,
} from "@voltis/modules/Http/Middleware/Types/MiddlewareReference";

// Drops the first element of a tuple type.
type DropFirst<Tuple extends readonly unknown[]> =
    Tuple extends readonly [unknown, ...infer Rest] ? Rest : never;

// Extracts the params beyond (context, next) from a middleware's handle() signature.
// Parameters with default values appear as optional in the resulting tuple, so
// Middleware.with() does not require them when the subclass provides defaults.
type MiddlewareParams<MiddlewareType extends Middleware> =
    DropFirst<DropFirst<Parameters<MiddlewareType['handle']>>>;

export abstract class Middleware implements MiddlewareContract
{
    // The rest parameter allows concrete subclasses to declare typed extra params
    // (required or with defaults) without a TypeScript override error. The runner
    // always calls handle(context, next) — params are spread in by MiddlewareResolver
    // when a BoundMiddlewareReference produced by with() is dispatched.
    public abstract handle(
        context: Context,
        next: MiddlewareNext,
        ...params: unknown[]
    ): HttpResponse | Promise<HttpResponse>;

    // Creates a BoundMiddlewareReference that carries this class + the given params.
    // TypeScript infers the allowed param types from the concrete subclass's handle()
    // signature (everything after context and next). Params with default values in
    // handle() appear as optional here, so with() does not need to be called for them.
    //
    // Usage:
    //   ThrottleMiddleware.with(60, '1m')   — both required params supplied
    //   ThrottleMiddleware.with(60)         — second param uses its default
    //   SessionMiddleware                   — no params, with() is never needed
    public static with<MiddlewareType extends Middleware>(
        this: new () => MiddlewareType,
        ...params: MiddlewareParams<MiddlewareType>
    ): BoundMiddlewareReference<MiddlewareType>
    {
        return { middlewareClass: this as MiddlewareClass<MiddlewareType>, params };
    }
}
