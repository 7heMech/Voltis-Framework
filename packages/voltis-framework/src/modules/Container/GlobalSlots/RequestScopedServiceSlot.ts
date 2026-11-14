import { FacadeLifetimeMismatchError } from "@voltis/modules/Container/GlobalSlots/Errors/FacadeLifetimeMismatchError";
import { GlobalServiceNotBoundError } from "@voltis/modules/Container/GlobalSlots/Errors/GlobalServiceNotBoundError";
import { InvalidFacadeSlotNameError } from "@voltis/modules/Container/GlobalSlots/Errors/InvalidFacadeSlotNameError";
import { NullServiceBindError } from "@voltis/modules/Container/GlobalSlots/Errors/NullServiceBindError";
import { RequestScopedLifetimeMismatchError } from "@voltis/modules/Container/GlobalSlots/Errors/RequestScopedLifetimeMismatchError";
import { SlotKindCollisionError } from "@voltis/modules/Container/GlobalSlots/Errors/SlotKindCollisionError";
import { SlotSealedError } from "@voltis/modules/Container/GlobalSlots/Errors/SlotSealedError";
import type { FacadeSlotOptions, GlobalServiceSlotOptions } from "@voltis/modules/Container/GlobalSlots/GlobalServiceSlot";
import { GlobalServiceSlot } from "@voltis/modules/Container/GlobalSlots/GlobalServiceSlot";
import { kebabCaseSlotSegment } from "@voltis/modules/Container/GlobalSlots/Helpers/kebabCaseSlotSegment";
import { RequestScopeEndedError } from "@voltis/modules/Container/RequestScope/Errors/RequestScopeEndedError";
import { RequestScope } from "@voltis/modules/Container/RequestScope/RequestScope";
import { Lifetime } from "@voltis/modules/Container/Types/Lifetime";
import type { ServiceToken } from "@voltis/modules/Container/Types/ServiceToken";
import type { ServiceContainer } from "@voltis/modules/Container/ServiceContainer";

type ServiceRecipe<ServiceType extends {}> = {
    readonly token: ServiceToken<ServiceType>;
    readonly container: ServiceContainer;
};

type RecipeBox<ServiceType extends {}> = {
    /**
     * Stamped at box creation so a key collision with the OTHER slot
     * kind (a facade name backing both lifetimes) fails loud on first
     * access instead of surfacing as an undefined-property read.
     */
    readonly slotKind: "RequestScopedServiceSlot";
    boundRecipe: ServiceRecipe<ServiceType> | null;
};

/**
 * The request-scoped sibling of {@link GlobalServiceSlot}: the storage
 * primitive behind facades whose service lives for one request, console
 * command or job attempt, not for the process. Where the singleton slot binds
 * an *instance* at boot, this slot binds a **recipe** — a service token
 * plus the container to resolve it through — and every `get()` resolves
 * through the active {@link RequestScope} frame's per-request store, so
 * concurrent invocations can never observe each other's instance.
 *
 * The recipe itself is boot wiring and therefore legitimately
 * process-wide state: it lives on `globalThis` under `Symbol.for(slotKey)`
 * exactly like the singleton slot's box (cross-bundle rationale
 * documented once, on `GlobalServiceSlot`).
 *
 * ## Contract
 *
 * - `bind(token, container)` installs the recipe and fails loud at bind
 *   time — a boot error, never a request-time surprise — when the
 *   token's registration is not request-scoped
 *   ({@link RequestScopedLifetimeMismatchError}): the resolver only
 *   memoises request-scoped bindings in the per-request store, so any
 *   other lifetime would silently construct a fresh instance per call.
 * - `get()` is async because container resolution is async. Its three
 *   unavailability modes each fail loud with their own error: no recipe
 *   bound ({@link GlobalServiceNotBoundError}), no active frame
 *   ({@link NoActiveRequestScopeError} via `RequestScope.requireFrame`),
 *   and a frame whose store is already disposed
 *   ({@link RequestScopeEndedError} — work that outlived the request's
 *   settlement, e.g. a fire-and-forget continuation; streaming
 *   producers are NOT this case — their scope lives until the stream
 *   settles). Within one frame, repeated `get()` calls return the same
 *   instance (store memoisation); across frames, instances are
 *   independent.
 * - `tryGet()` returns `null` for all three unavailability modes — for
 *   consumers that own the "not available" decision themselves.
 *   Resolution failures still propagate.
 * - `isBound()` reports recipe presence only — "did boot wire this?",
 *   deliberately independent of whether a frame is active.
 * - The write surface shares the serve-time seal owned by
 *   `GlobalServiceSlot.sealBinds()` / `unsealBinds()` — one process-wide
 *   flag for both slot kinds, so `Application.run()`, `shutdown()`, and
 *   the test sweep need no slot-kind awareness.
 * - Every box is stamped with its slot kind, and both primitives fail
 *   loud with {@link SlotKindCollisionError} on any access to a key
 *   holding the other kind's state: a facade name backing both
 *   lifetimes is a wiring bug surfaced at class-definition or boot
 *   time, never a degraded read.
 */
export class RequestScopedServiceSlot<ServiceType extends {}>
{
    public static readonly displayName: string = "RequestScopedServiceSlot";

    private readonly slotSymbol: symbol;
    private readonly serviceLabel: string;
    private readonly bootHint: string;

    public constructor(options: GlobalServiceSlotOptions)
    {
        this.slotSymbol = Symbol.for(options.slotKey);
        this.serviceLabel = options.serviceLabel;
        this.bootHint = options.bootHint;
    }

    /**
     * Construct the slot behind a userland request-scoped facade,
     * deriving the same `app.facades.<module>.<facade>` key as
     * `GlobalServiceSlot.forFacade` — one facade name owns one slot key
     * regardless of lifetime — with a bind hint matching this slot's
     * two-argument recipe `bind`.
     *
     * The optional `lifetime` is the facade's declared-lifetime marker
     * passed through for validation: this primitive pairs with
     * `Lifetime.REQUEST_SCOPED` only, so a mismatched marker fails loud
     * at class-definition time. Generated facades pass their class
     * marker (`lifetime: Cart.lifetime`) so the two spellings can never
     * drift.
     */
    public static forFacade<ServiceType extends {}>(
        options: FacadeSlotOptions & { readonly lifetime?: typeof Lifetime.REQUEST_SCOPED }
    ): RequestScopedServiceSlot<ServiceType>
    {
        const facadeSegment = kebabCaseSlotSegment(options.facadeName);

        if (facadeSegment.length === 0)
        {
            throw new InvalidFacadeSlotNameError({
                fieldName: "facadeName",
                receivedValue: options.facadeName,
                slotKind: "RequestScopedServiceSlot",
            });
        }

        const moduleSegment = kebabCaseSlotSegment(options.module);

        if (moduleSegment.length === 0)
        {
            throw new InvalidFacadeSlotNameError({
                fieldName: "module",
                receivedValue: options.module,
                slotKind: "RequestScopedServiceSlot",
            });
        }

        // The literal option type already rejects a mismatched marker at
        // compile time; this guard holds the declaration against plain
        // JavaScript callers and values forced past a cast.
        const declaredLifetime: string | undefined = options.lifetime;

        if (declaredLifetime !== undefined && declaredLifetime !== Lifetime.REQUEST_SCOPED)
        {
            throw new FacadeLifetimeMismatchError({
                facadeName: options.facadeName,
                slotKind: "RequestScopedServiceSlot",
                expectedLifetime: Lifetime.REQUEST_SCOPED,
                declaredLifetime: declaredLifetime,
            });
        }

        return new RequestScopedServiceSlot<ServiceType>({
            slotKey: `app.facades.${moduleSegment}.${facadeSegment}`,
            serviceLabel: `${options.facadeName}.*`,
            bootHint:
                "was used before its backing service was bound. " +
                `Bind it in the owning module's boot() with ${options.facadeName}.bind(YourService, container) ` +
                "after registering the service request-scoped in register().",
        });
    }

    /**
     * Install the recipe: which token to resolve, and which container to
     * resolve it through. The container is taken explicitly — the slot
     * never service-locates one — and the token's registered lifetime is
     * verified here so a mis-registered service surfaces at boot.
     */
    public bind(token: ServiceToken<ServiceType>, container: ServiceContainer): void
    {
        if (GlobalServiceSlot.areBindsSealed())
        {
            throw new SlotSealedError({
                serviceLabel: this.serviceLabel,
                attemptedAction: "bind",
                slotKind: "RequestScopedServiceSlot",
            });
        }

        // The parameter types already reject nullish arguments; these
        // guards hold the recipe invariant against values forced past
        // the types (casts, plain JavaScript callers).
        if (token === null || token === undefined)
        {
            throw new NullServiceBindError({
                serviceLabel: this.serviceLabel,
                receivedValue: token === null ? "null" : "undefined",
                slotKind: "RequestScopedServiceSlot",
            });
        }

        if (container === null || container === undefined)
        {
            throw new NullServiceBindError({
                serviceLabel: this.serviceLabel,
                receivedValue: container === null ? "null" : "undefined",
                slotKind: "RequestScopedServiceSlot",
            });
        }

        const registeredLifetime = container.findRegisteredLifetime(token);

        if (registeredLifetime !== Lifetime.REQUEST_SCOPED)
        {
            throw new RequestScopedLifetimeMismatchError({
                serviceLabel: this.serviceLabel,
                actualLifetime: registeredLifetime,
            });
        }

        this.readBox().boundRecipe = { token: token, container: container };
    }

    public async get(): Promise<ServiceType>
    {
        const boundRecipe = this.readBox().boundRecipe;

        if (boundRecipe === null)
        {
            throw new GlobalServiceNotBoundError({
                serviceLabel: this.serviceLabel,
                bootHint: this.bootHint,
            });
        }

        const activeFrame = RequestScope.requireFrame({ accessDescription: this.serviceLabel });

        if (activeFrame.requestScopedInstanceStore.isDisposed)
        {
            throw new RequestScopeEndedError({ serviceLabel: this.serviceLabel });
        }

        return await boundRecipe.container.resolve<ServiceType>(
            boundRecipe.token,
            activeFrame.requestScopedInstanceStore
        );
    }

    public async tryGet(): Promise<ServiceType | null>
    {
        const boundRecipe = this.readBox().boundRecipe;

        if (boundRecipe === null)
        {
            return null;
        }

        const activeFrame = RequestScope.currentFrame();

        if (activeFrame === null)
        {
            return null;
        }

        if (activeFrame.requestScopedInstanceStore.isDisposed)
        {
            return null;
        }

        return await boundRecipe.container.resolve<ServiceType>(
            boundRecipe.token,
            activeFrame.requestScopedInstanceStore
        );
    }

    public isBound(): boolean
    {
        return this.readBox().boundRecipe !== null;
    }

    public reset(): void
    {
        if (GlobalServiceSlot.areBindsSealed())
        {
            throw new SlotSealedError({
                serviceLabel: this.serviceLabel,
                attemptedAction: "reset",
                slotKind: "RequestScopedServiceSlot",
            });
        }

        const globalRecord = globalThis as Record<PropertyKey, unknown>;

        delete globalRecord[this.slotSymbol];
    }

    private readBox(): RecipeBox<ServiceType>
    {
        const globalRecord = globalThis as Record<PropertyKey, unknown>;
        const existingBox = globalRecord[this.slotSymbol] as RecipeBox<ServiceType> | undefined;

        if (existingBox !== undefined)
        {
            // A box of the other slot kind at this key means one facade
            // name is backing two lifetimes — a wiring bug that must fail
            // loud on every access, never read across incompatible shapes.
            if (existingBox.slotKind !== "RequestScopedServiceSlot")
            {
                throw new SlotKindCollisionError({
                    serviceLabel: this.serviceLabel,
                    expectedSlotKind: "RequestScopedServiceSlot",
                    foundSlotKind: String((existingBox as { slotKind?: unknown }).slotKind ?? "unknown"),
                });
            }

            return existingBox;
        }

        const freshBox: RecipeBox<ServiceType> = {
            slotKind: "RequestScopedServiceSlot",
            boundRecipe: null,
        };

        globalRecord[this.slotSymbol] = freshBox;

        return freshBox;
    }
}
