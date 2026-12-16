import type { DependencyPathStep } from "#voltis/modules/Container/Types/DependencyPathStep";

type RequestScopedResolutionWithoutStoreErrorOptions = {
    readonly requestScopedLabel: string;
    readonly dependencyPath: readonly DependencyPathStep[];
};

/**
 * Thrown when a resolution that was given no per-request store reaches
 * a request-scoped service while a request scope is live. The request's
 * own instance is kept in that scope's store, which the resolution was
 * not handed, so the instance it built would be a second one that only
 * its caller holds, while the rest of the request shares the first.
 *
 * Outside a live scope the same resolution builds the service for the
 * call: there is no request whose instance it could differ from.
 *
 * Its labels are resolution keys, the same keys cycle errors and
 * `CaptiveResolutionError` name.
 */
export class RequestScopedResolutionWithoutStoreError extends Error
{
    public static readonly displayName: string = "RequestScopedResolutionWithoutStoreError";

    public readonly requestScopedLabel: string;
    /**
     * From the root of the resolution to the request-scoped key, both
     * ends included.
     */
    public readonly dependencyPath: readonly DependencyPathStep[];

    public constructor(options: RequestScopedResolutionWithoutStoreErrorOptions)
    {
        super(RequestScopedResolutionWithoutStoreError.composeMessage(options));
        this.name = "RequestScopedResolutionWithoutStoreError";
        this.requestScopedLabel = options.requestScopedLabel;
        this.dependencyPath = options.dependencyPath;
    }

    private static composeMessage(options: RequestScopedResolutionWithoutStoreErrorOptions): string
    {
        const renderedPath = options.dependencyPath
            .map((step) => `${step.label} (${step.lifetime})`)
            .join(" -> ");

        return (
            `Request-scoped '${options.requestScopedLabel}' was resolved with no per-request store while a request ` +
            `scope is active: ${renderedPath}. The instance would belong to this one call, while the rest of the ` +
            "request shares another, kept in the scope's store. Reach it through a path that carries the request's " +
            "store: a constructor parameter of a class the framework builds for the request (a controller, a " +
            "middleware, a handler), a request-scoped facade, or container.resolve() with the scope's store as its " +
            "second argument."
        );
    }
}
