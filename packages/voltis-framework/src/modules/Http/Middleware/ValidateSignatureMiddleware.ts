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
 * `UrlGenerator` is constructor-injected and required — the middleware is
 * registered as a framework service so the container threads the dependency in,
 * rather than the middleware reaching for a global, and a zero-argument `new`
 * is a compile error at every direct construction site. The runtime guard is
 * defence in depth, not a substitute for the type: a container-less resolver
 * constructs middleware through the erased `MiddlewareClass` shape
 * (`new (...args: any[])`), which the type system cannot police, so a missing
 * dependency on that path still fails loud with a clear wiring error instead of
 * deferring a broken signed-URL guard to its first request.
 */
export class ValidateSignatureMiddleware extends Middleware
{
    private readonly urlGenerator: UrlGenerator;

    public constructor(urlGenerator: UrlGenerator)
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
