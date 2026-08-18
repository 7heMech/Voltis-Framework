import type { Lifetime } from "@voltis/modules/Container/Types/Lifetime";

/**
 * Thrown by a slot's `forFacade` when the facade's declared lifetime
 * marker does not match the slot primitive being constructed. The
 * marker (`public static readonly lifetime = Lifetime.…` on the facade
 * class) and the slot are two spellings of one declaration — letting
 * them disagree would advertise one lifetime while delivering another,
 * so the mismatch fails loud at class-definition time. TypeScript's
 * literal option types already reject this at compile time; the runtime
 * check catches plain-JavaScript callers and values forced past a cast.
 */
export class FacadeLifetimeMismatchError extends Error
{
    public static readonly displayName: string = "FacadeLifetimeMismatchError";

    public readonly facadeName: string;
    public readonly slotKind: "GlobalServiceSlot" | "RequestScopedServiceSlot";
    public readonly expectedLifetime: Lifetime;
    public readonly declaredLifetime: string;

    public constructor(options: {
        readonly facadeName: string;
        readonly slotKind: "GlobalServiceSlot" | "RequestScopedServiceSlot";
        readonly expectedLifetime: Lifetime;
        readonly declaredLifetime: string;
    })
    {
        super(
            `${options.facadeName} declares the lifetime marker ${JSON.stringify(options.declaredLifetime)} ` +
            `but constructed its slot with ${options.slotKind}.forFacade, which pairs with the ` +
            `'${options.expectedLifetime}' lifetime. The marker and the slot primitive must agree — ` +
            "GlobalServiceSlot pairs with Lifetime.SINGLETON, RequestScopedServiceSlot with " +
            "Lifetime.REQUEST_SCOPED. Switch the slot primitive to match the marker, or correct the marker."
        );
        this.name = "FacadeLifetimeMismatchError";
        this.facadeName = options.facadeName;
        this.slotKind = options.slotKind;
        this.expectedLifetime = options.expectedLifetime;
        this.declaredLifetime = options.declaredLifetime;
    }
}
