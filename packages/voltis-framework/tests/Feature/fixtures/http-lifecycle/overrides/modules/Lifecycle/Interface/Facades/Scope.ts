// Composed over `minimal-app` as `modules/Lifecycle/Interface/Facades/Scope.ts`.
// A request-scoped facade over the RequestScopeToken service — the fixture's
// stand-in for DB.session()-style per-request facades, shaped exactly like
// `create:facade --request-scoped` output so the feature tier drives the same
// anatomy userland generates. The recipe is bound once in LifecycleModule's
// boot(); every read resolves through the active request scope.
import { RequestScopedServiceSlot } from "@voltis/modules/Container/GlobalSlots/RequestScopedServiceSlot";
import type { ServiceContainer } from "@voltis/modules/Container/ServiceContainer";
import { Lifetime } from "@voltis/modules/Container/Types/Lifetime";
import type { ServiceToken } from "@voltis/modules/Container/Types/ServiceToken";
import { RequestScopeToken } from "../../Application/Services/RequestScopeToken";

export abstract class Scope
{
    public static readonly displayName: string = "Scope";

    public static readonly lifetime = Lifetime.REQUEST_SCOPED;

    private static readonly slot = RequestScopedServiceSlot.forFacade<RequestScopeToken>({
        facadeName: "Scope",
        module: "Lifecycle",
        lifetime: Scope.lifetime,
    });

    public static bind(serviceToken: ServiceToken<RequestScopeToken>, container: ServiceContainer): void
    {
        Scope.slot.bind(serviceToken, container);
    }

    public static async current(): Promise<RequestScopeToken>
    {
        return Scope.slot.get();
    }

    public static reset(): void
    {
        Scope.slot.reset();
    }
}
