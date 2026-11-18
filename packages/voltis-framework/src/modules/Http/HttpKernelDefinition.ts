import type { Application } from "@voltis/modules/System/Application";
import { KernelDefinition } from "@voltis/modules/System/KernelDefinition";
import type { ExceptionHandlerMapping } from "@voltis/modules/Http/ExceptionHandling/ExceptionHandlerMapping";
import type { ErrorViewDefinitions } from "@voltis/modules/Http/ExceptionHandling/Types/ErrorViewDefinitions";
import type { InputTransformReference } from "@voltis/modules/Http/Inputs/Transforms/InputTransform";
import type { MiddlewareReference } from "@voltis/modules/Http/Middleware/Types/MiddlewareReference";

/**
 * Userland-extension abstract base for the HTTP kernel definition.
 *
 * Userland subclasses this in `bootstrap/HttpKernel.ts` and declares its
 * channel-specific configuration via the protected fields:
 * `globalBeforeMiddleware`, `globalAfterMiddleware`, `exceptionHandlers`,
 * `errorViews` and `inputTransforms`. Each field is optional — leaving any
 * of them at its empty default is a valid configuration that produces no
 * calls on the application.
 *
 * The framework owns `register()` so userland never has to know which
 * fluent methods on `Application` correspond to which declared field. When
 * the framework adds a new HTTP-channel concern in future (for example a new
 * fluent registration method), this base class is the single place that
 * needs updating — every existing userland subclass picks the new behaviour
 * up automatically.
 *
 * Distinct from `HttpKernel` (the runtime kernel that dispatches requests
 * through middleware, controllers, and exception handlers): that class
 * remains the authoritative HTTP runtime; this class is the declarative
 * configuration surface that runtime reads at boot.
 */
export abstract class HttpKernelDefinition extends KernelDefinition
{
    protected readonly globalBeforeMiddleware: readonly MiddlewareReference[] = [];
    protected readonly globalAfterMiddleware: readonly MiddlewareReference[] = [];
    protected readonly exceptionHandlers: readonly ExceptionHandlerMapping[] = [];
    /**
     * The views HTML error pages are rendered with: a view class for a
     * status from 400 to 599, and one under `default` for every status
     * with none of its own.
     *
     *     protected override readonly errorViews = { 404: NotFoundView, default: ErrorView };
     *
     * A view is given the status, the message and the field errors the
     * framework's built-in page shows (`ErrorViewProps`), or takes no
     * props at all. It has no session to read. A status with no view,
     * and a view that fails to render, get the built-in page.
     */
    protected readonly errorViews: ErrorViewDefinitions = {};
    /**
     * Application-wide input transforms, applied in declaration order to the
     * parsed body of every request before the handler runs. The base default is
     * empty — a kernel that declares none normalises nothing. Distinct from
     * middleware: a transform reshapes parsed input at the parse layer, one
     * lifecycle phase earlier than request/response middleware.
     */
    protected readonly inputTransforms: readonly InputTransformReference[] = [];

    /**
     * Framework-internal — **DO NOT override.** This method wires every
     * declared field above (`globalBeforeMiddleware`, `globalAfterMiddleware`,
     * `exceptionHandlers`, `errorViews`, `inputTransforms`) into the application's existing
     * fluent API. Subclasses customise the HTTP channel by **declaring fields**,
     * not by reimplementing `register()`. Overriding it bypasses the framework's
     * wiring and breaks new HTTP-channel concerns added in future versions.
     */
    public override register(application: Application): void
    {
        if (this.globalBeforeMiddleware.length > 0)
        {
            application.middleware(...this.globalBeforeMiddleware);
        }

        if (this.globalAfterMiddleware.length > 0)
        {
            application.afterMiddleware(...this.globalAfterMiddleware);
        }

        if (this.exceptionHandlers.length > 0)
        {
            application.exceptionHandlers(...this.exceptionHandlers);
        }

        if (Object.keys(this.errorViews).length > 0)
        {
            application.errorViews(this.errorViews);
        }

        if (this.inputTransforms.length > 0)
        {
            application.inputTransforms(...this.inputTransforms);
        }
    }
}
