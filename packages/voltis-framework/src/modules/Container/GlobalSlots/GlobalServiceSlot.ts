import { FacadeLifetimeMismatchError } from "#voltis/modules/Container/GlobalSlots/Errors/FacadeLifetimeMismatchError";
import { GlobalServiceNotBoundError } from "#voltis/modules/Container/GlobalSlots/Errors/GlobalServiceNotBoundError";
import { InvalidFacadeSlotNameError } from "#voltis/modules/Container/GlobalSlots/Errors/InvalidFacadeSlotNameError";
import { NullServiceBindError } from "#voltis/modules/Container/GlobalSlots/Errors/NullServiceBindError";
import { SlotKindCollisionError } from "#voltis/modules/Container/GlobalSlots/Errors/SlotKindCollisionError";
import { SlotSealedError } from "#voltis/modules/Container/GlobalSlots/Errors/SlotSealedError";
import { kebabCaseSlotSegment } from "#voltis/modules/Container/GlobalSlots/Helpers/kebabCaseSlotSegment";
import { Lifetime } from "#voltis/modules/Container/Types/Lifetime";

export type GlobalServiceSlotOptions = {
    /** The `Symbol.for(...)` registry key — an explicit literal, unique per slot. */
    readonly slotKey: string;

    /** The consumer-facing surface named in the not-bound error, e.g. `"Hash.* / HashManager"`. */
    readonly serviceLabel: string;

    /** The rest of the not-bound sentence, starting with the verb phrase, e.g. `"was used before …"`. */
    readonly bootHint: string;
};

export type FacadeSlotOptions = {
    /** The facade's plain class name as written in source, e.g. `"Cart"` — an explicit literal, never `SomeClass.name`. */
    readonly facadeName: string;

    /** The owning module's name (`"Billing"`); shared facades pass `"shared"`. Kebab-cased into the slot key. */
    readonly module: string;
};

type SlotBox<ServiceType> = {
    /**
     * Stamped at box creation so a key collision with the OTHER slot
     * kind (a facade name backing both lifetimes) fails loud on first
     * access instead of surfacing as an undefined-property read.
     */
    readonly slotKind: "GlobalServiceSlot";
    boundService: ServiceType | null;
};

/**
 * The serve-time write seal, shared by every slot and every bundle copy
 * (the flag lives on `globalThis` exactly like the slots themselves).
 */
const BINDS_SEALED_FLAG_KEY = Symbol.for("voltis.framework.GlobalServiceSlot.bindsSealed");

type BindsSealedFlag = {
    sealed: boolean;
};

/**
 * A cross-bundle global slot: the default storage primitive behind the
 * framework's global accessors (`Global<X>Accessor.ts`) and the facades
 * and helpers built on them (`Hash.*`, `Lockbox.*`, `log()`, `app()`, …).
 * Accessors whose state genuinely departs from this contract (multi-field
 * lifecycles, partial resets, write-once semantics) hand-roll the same
 * pattern instead — their headers state which clause they depart from.
 *
 * ## Why `globalThis` + `Symbol.for`, never a module-scoped variable
 *
 * The framework bundle and dynamically-imported userland files can each
 * carry their own physical copy of a framework module at runtime: a
 * production build inlines `#voltis/modules/*` into the bundle, while
 * files loaded via dynamic `import()` from disk (e.g. userland
 * `config/*.ts`) resolve the same modules against the workspace/package
 * graph. Each copy gets its own module scope, so a module-scoped `let`
 * diverges — the framework module's `register()` writes one copy's
 * variable while a consumer running from the other copy reads its own
 * copy's `null`, surfacing "not booted" errors even though boot
 * completed. Storing the bound instance on `globalThis` under a
 * `Symbol.for(...)` key collapses every copy onto one slot: `Symbol.for`
 * is registry-keyed by the JS engine, so the same `slotKey` resolves to
 * the same symbol from every copy of this file.
 *
 * ## Contract
 *
 * - `bind()` installs the service; rebinding replaces it (tests use
 *   this to inject stubs).
 * - `get()` fails loud with {@link GlobalServiceNotBoundError} while
 *   the slot is unbound.
 * - `tryGet()` serves consumers that own the "not bound yet" decision
 *   themselves (e.g. the Validation rule registry, where an unbound
 *   slot is a legitimate pre-boot state).
 * - `reset()` deletes the `globalThis` key entirely, so a fresh read
 *   re-creates an unbound slot. Accessors export their reset for test
 *   isolation, and every framework slot's reset is registered in
 *   `Testing/Internal/System/FrameworkGlobalsReset` — the ONE
 *   boot-isolation sweep.
 * - While the application is serving, the write surface is sealed:
 *   `Application.run()` calls `sealBinds()` once the server accepts
 *   requests, `bind()` / `reset()` throw {@link SlotSealedError} until
 *   `shutdown()` settles, and reads are unaffected. Slots bind once at
 *   boot; tests stub before `run()` or after shutdown.
 * - A slot holds exactly one non-null service; `null` is the unbound
 *   sentinel, so "bound to null" is unrepresentable by design. The
 *   generic enforces this at compile time (`ServiceType extends {}`
 *   rejects nullable type arguments), and `bind()` fails loud at
 *   runtime if a null or undefined value is forced past the types —
 *   silently accepting either would invert `isBound()` / `get()`.
 * - Every box is stamped with its slot kind, and any access to a key
 *   holding the request-scoped sibling's state fails loud with
 *   `SlotKindCollisionError` — a facade name backing both lifetimes is
 *   a wiring bug surfaced at first access, never a degraded read.
 *
 * Every option string is an explicit literal supplied by the owning
 * accessor — never derived from `constructor.name` or anything else a
 * minifier can mangle.
 */
export class GlobalServiceSlot<ServiceType extends {}>
{
    public static readonly displayName: string = "GlobalServiceSlot";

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
     * Construct the slot behind a userland facade, deriving the wiring
     * detail the raw constructor asks for explicitly:
     *
     * - `slotKey` — `app.facades.<module>.<facade>` (both segments
     *   kebab-cased), mirroring the framework's `voltis.framework.*`
     *   slot-key namespace on the app side.
     * - `serviceLabel` — `<FacadeName>.*`, the consumer-facing surface.
     * - `bootHint` — the standard bind-it-in-the-module-boot message.
     *
     * Both option strings are explicit literals supplied by the caller
     * (the `create:facade` generator writes them), so the derivation is
     * minification-safe by construction. Facades needing a bespoke key
     * or message use the raw constructor instead.
     *
     * The optional `lifetime` is the facade's declared-lifetime marker
     * passed through for validation: this primitive pairs with
     * `Lifetime.SINGLETON` only, so a facade whose marker says anything
     * else fails loud at class-definition time instead of advertising
     * one lifetime while delivering another. Generated facades pass
     * their class marker (`lifetime: Cart.lifetime`) so the two
     * spellings can never drift.
     */
    public static forFacade<ServiceType extends {}>(
        options: FacadeSlotOptions & { readonly lifetime?: typeof Lifetime.SINGLETON }
    ): GlobalServiceSlot<ServiceType>
    {
        const facadeSegment = kebabCaseSlotSegment(options.facadeName);

        if (facadeSegment.length === 0)
        {
            throw new InvalidFacadeSlotNameError({
                fieldName: "facadeName",
                receivedValue: options.facadeName,
                slotKind: "GlobalServiceSlot",
            });
        }

        const moduleSegment = kebabCaseSlotSegment(options.module);

        if (moduleSegment.length === 0)
        {
            throw new InvalidFacadeSlotNameError({
                fieldName: "module",
                receivedValue: options.module,
                slotKind: "GlobalServiceSlot",
            });
        }

        // The literal option type already rejects a mismatched marker at
        // compile time; this guard holds the declaration against plain
        // JavaScript callers and values forced past a cast.
        const declaredLifetime: string | undefined = options.lifetime;

        if (declaredLifetime !== undefined && declaredLifetime !== Lifetime.SINGLETON)
        {
            throw new FacadeLifetimeMismatchError({
                facadeName: options.facadeName,
                slotKind: "GlobalServiceSlot",
                expectedLifetime: Lifetime.SINGLETON,
                declaredLifetime: declaredLifetime,
            });
        }

        return new GlobalServiceSlot<ServiceType>({
            slotKey: `app.facades.${moduleSegment}.${facadeSegment}`,
            serviceLabel: `${options.facadeName}.*`,
            bootHint:
                "was used before its backing service was bound. " +
                `Bind it in the owning module's boot() with ${options.facadeName}.bind(...).`,
        });
    }

    /**
     * Seal every slot's write surface process-wide. Called by
     * `Application.run()` once the server is accepting requests — a
     * rebind or reset mid-serve would swap or clear the service under
     * every in-flight request. Reopened when `shutdown()` settles, and
     * by the test sweep in `FrameworkGlobalsReset`.
     */
    public static sealBinds(): void
    {
        GlobalServiceSlot.readSealFlag().sealed = true;
    }

    /** Reopen the write surface — `shutdown()`'s settle counterpart to {@link sealBinds}. */
    public static unsealBinds(): void
    {
        GlobalServiceSlot.readSealFlag().sealed = false;
    }

    public static areBindsSealed(): boolean
    {
        return GlobalServiceSlot.readSealFlag().sealed;
    }

    private static readSealFlag(): BindsSealedFlag
    {
        const globalRecord = globalThis as Record<PropertyKey, unknown>;
        const existingFlag = globalRecord[BINDS_SEALED_FLAG_KEY] as BindsSealedFlag | undefined;

        if (existingFlag !== undefined)
        {
            return existingFlag;
        }

        const freshFlag: BindsSealedFlag = {
            sealed: false,
        };

        globalRecord[BINDS_SEALED_FLAG_KEY] = freshFlag;

        return freshFlag;
    }

    public bind(service: ServiceType): void
    {
        if (GlobalServiceSlot.areBindsSealed())
        {
            throw new SlotSealedError({
                serviceLabel: this.serviceLabel,
                attemptedAction: "bind",
                slotKind: "GlobalServiceSlot",
            });
        }

        // The generic already rejects nullable service types; this guard
        // holds the sentinel invariant against values forced past the
        // types (casts, plain JavaScript callers).
        if (service === null || service === undefined)
        {
            throw new NullServiceBindError({
                serviceLabel: this.serviceLabel,
                receivedValue: service === null ? "null" : "undefined",
                slotKind: "GlobalServiceSlot",
            });
        }

        this.readBox().boundService = service;
    }

    public get(): ServiceType
    {
        const boundService = this.readBox().boundService;

        if (boundService === null)
        {
            throw new GlobalServiceNotBoundError({
                serviceLabel: this.serviceLabel,
                bootHint: this.bootHint,
            });
        }

        return boundService;
    }

    public tryGet(): ServiceType | null
    {
        return this.readBox().boundService;
    }

    public isBound(): boolean
    {
        return this.readBox().boundService !== null;
    }

    public reset(): void
    {
        if (GlobalServiceSlot.areBindsSealed())
        {
            throw new SlotSealedError({
                serviceLabel: this.serviceLabel,
                attemptedAction: "reset",
                slotKind: "GlobalServiceSlot",
            });
        }

        const globalRecord = globalThis as Record<PropertyKey, unknown>;

        delete globalRecord[this.slotSymbol];
    }

    private readBox(): SlotBox<ServiceType>
    {
        const globalRecord = globalThis as Record<PropertyKey, unknown>;
        const existingBox = globalRecord[this.slotSymbol] as SlotBox<ServiceType> | undefined;

        if (existingBox !== undefined)
        {
            // A box of the other slot kind at this key means one facade
            // name is backing two lifetimes — a wiring bug that must fail
            // loud on every access, never read across incompatible shapes.
            if (existingBox.slotKind !== "GlobalServiceSlot")
            {
                throw new SlotKindCollisionError({
                    serviceLabel: this.serviceLabel,
                    expectedSlotKind: "GlobalServiceSlot",
                    foundSlotKind: String((existingBox as { slotKind?: unknown }).slotKind ?? "unknown"),
                });
            }

            return existingBox;
        }

        const freshBox: SlotBox<ServiceType> = {
            slotKind: "GlobalServiceSlot",
            boundService: null,
        };

        globalRecord[this.slotSymbol] = freshBox;

        return freshBox;
    }
}
