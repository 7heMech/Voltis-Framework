import { Lifetime } from "#voltis/modules/Container/Types/Lifetime";

/**
 * Thrown when `RequestScopedServiceSlot.bind` receives a token whose
 * container registration is not request-scoped (or does not exist).
 * The slot resolves through the per-request store, and the resolver
 * only memoises request-scoped bindings there — any other lifetime
 * would silently construct a fresh instance per call, defeating the
 * very identity the slot promises. Surfacing the mismatch at bind time
 * keeps this a boot error, never a quietly-wrong runtime behaviour.
 */
export class RequestScopedLifetimeMismatchError extends Error
{
    public static readonly displayName: string = "RequestScopedLifetimeMismatchError";

    public readonly serviceLabel: string;
    public readonly actualLifetime: Lifetime | null;

    public constructor(options: { readonly serviceLabel: string; readonly actualLifetime: Lifetime | null })
    {
        super(RequestScopedLifetimeMismatchError.composeMessage(options));
        this.name = "RequestScopedLifetimeMismatchError";
        this.serviceLabel = options.serviceLabel;
        this.actualLifetime = options.actualLifetime;
    }

    private static composeMessage(options: {
        readonly serviceLabel: string;
        readonly actualLifetime: Lifetime | null;
    }): string
    {
        if (options.actualLifetime === null)
        {
            return (
                `${options.serviceLabel} was bound to a token the container has no registration for. ` +
                "A request-scoped slot resolves through the per-request store, which only applies to " +
                "request-scoped registrations — register the backing service with " +
                "container.requestScoped(...) or bindFactoryRequestScoped(...) in the owning module's " +
                "register() before binding the facade in boot()."
            );
        }

        return (
            `${options.serviceLabel} was bound to a token registered with the ` +
            `'${options.actualLifetime}' lifetime. A request-scoped slot resolves through the ` +
            "per-request store, and the resolver only memoises request-scoped bindings there — any " +
            "other lifetime would silently construct a fresh instance per call. Register the backing " +
            "service with container.requestScoped(...) or bindFactoryRequestScoped(...) instead."
        );
    }
}
