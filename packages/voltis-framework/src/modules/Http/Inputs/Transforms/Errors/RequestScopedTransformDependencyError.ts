import type { RequestScopedResolutionWithoutStoreError } from "@voltis/modules/Container/Errors/RequestScopedResolutionWithoutStoreError";

/**
 * Thrown when an input transform cannot be built because a service its
 * constructor reaches is request-scoped. A transform is built once and
 * kept for the life of the application, so a request-scoped service it
 * took would be kept with it and shared by every later request.
 *
 * This is a mistake in the application's wiring, never a client error,
 * so it extends `Error` directly and surfaces as a 500. The container's
 * own refusal, which names the path to the service, is kept on `cause`.
 */
export class RequestScopedTransformDependencyError extends Error
{
    public static readonly displayName: string = "RequestScopedTransformDependencyError";

    public readonly code = "http-request-scoped-transform-dependency" as const;

    public readonly transformName: string;
    public readonly requestScopedLabel: string;

    public constructor(transformName: string, cause: RequestScopedResolutionWithoutStoreError)
    {
        const renderedPath = cause.dependencyPath
            .map((step) => `${step.label} (${step.lifetime})`)
            .join(" -> ");

        super(
            `Input transform '${transformName}' cannot be built: its constructor reaches the request-scoped ` +
            `service '${cause.requestScopedLabel}' (${renderedPath}). A transform is built once and kept for the ` +
            "life of the application, so it can take only services that live that long. Work that needs a " +
            "request-scoped service belongs in a middleware, which is built for each request.",
            { cause }
        );
        this.name = "RequestScopedTransformDependencyError";
        this.transformName = transformName;
        this.requestScopedLabel = cause.requestScopedLabel;
    }
}
