// Composed over `minimal-app` as `modules/Signals/Interface/Facades/Trail.ts`.
import { Lifetime, RequestScopedServiceSlot } from "#voltis/modules/Container/main";
import type { ServiceContainer, ServiceToken } from "#voltis/modules/Container/main";
import { SignalTrail } from "../../Application/Services/SignalTrail";

// The current request's trail, for code the container does not build: a
// closure listener, and a route closure.
export abstract class Trail
{
    public static readonly displayName: string = "Trail";

    public static readonly lifetime = Lifetime.REQUEST_SCOPED;

    private static readonly slot = RequestScopedServiceSlot.forFacade<SignalTrail>({
        facadeName: "Trail",
        module: "Signals",
        lifetime: Trail.lifetime,
    });

    public static bind(serviceToken: ServiceToken<SignalTrail>, container: ServiceContainer): void
    {
        Trail.slot.bind(serviceToken, container);
    }

    public static async current(): Promise<SignalTrail>
    {
        return Trail.slot.get();
    }
}
