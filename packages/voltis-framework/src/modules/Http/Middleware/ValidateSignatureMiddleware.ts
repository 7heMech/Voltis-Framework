import { Middleware } from "@voltis/modules/Http/Middleware/Middleware";
import { InvalidSignatureException } from "@voltis/modules/Http/Exceptions/InvalidSignatureException";
import type { Context } from "@voltis/modules/Http/Context";
import type { HttpResponse } from "@voltis/modules/Http/HttpResponse";
import type { MiddlewareNext } from "@voltis/modules/Http/Middleware/Types/MiddlewareNext";
import type { UrlGenerator } from "@voltis/modules/Http/Url/UrlGenerator";

/**
 * Route guard for signed URLs: rejects any request whose signature is missing,
 * tampered, or expired with a 403 {@link InvalidSignatureException} before the
 * handler runs.
 *
 *     router.get("/unsubscribe/:user", handler)
 *         .name("unsubscribe")
 *         .middleware(ValidateSignatureMiddleware);
 *
 * `UrlGenerator` is constructor-injected — the middleware is registered as a
 * framework service so the container threads the dependency in, rather than the
 * middleware reaching for a global. The parameter is optional because a
 * container-less resolver falls back to a bare zero-argument `new`: when that
 * path runs without the framework registration supplying the dependency, the
 * constructor fails loud with a clear error instead of deferring a broken
 * middleware to its first request.
 */
export class ValidateSignatureMiddleware extends Middleware
{
    private readonly urlGenerator: UrlGenerator;

    public constructor(urlGenerator?: UrlGenerator)
    {
        super();

        if (urlGenerator === undefined)
        {
            throw new Error(
                "ValidateSignatureMiddleware requires a UrlGenerator. Resolve it through the container " +
                "(reference the class on a route) rather than constructing it directly."
            );
        }

        this.urlGenerator = urlGenerator;
    }

    public async handle(context: Context, next: MiddlewareNext): Promise<HttpResponse>
    {
        if (this.urlGenerator.hasValidSignature(context.request) === false)
        {
            throw new InvalidSignatureException();
        }

        return next();
    }
}
