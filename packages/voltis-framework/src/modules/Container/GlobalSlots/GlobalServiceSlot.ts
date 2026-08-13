import { GlobalServiceNotBoundError } from "@voltis/modules/Container/GlobalSlots/Errors/GlobalServiceNotBoundError";
import { kebabCaseSlotSegment } from "@voltis/modules/Container/GlobalSlots/Helpers/kebabCaseSlotSegment";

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
    boundService: ServiceType | null;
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
 * production build inlines `@voltis/modules/*` into the bundle, while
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
 * - A slot holds exactly one non-null service; `null` is the unbound
 *   sentinel, so "bound to null" is unrepresentable by design. The
 *   generic enforces this at compile time (`ServiceType extends {}`
 *   rejects nullable type arguments), and `bind()` fails loud at
 *   runtime if a null or undefined value is forced past the types —
 *   silently accepting either would invert `isBound()` / `get()`.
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
     */
    public static forFacade<ServiceType extends {}>(options: FacadeSlotOptions): GlobalServiceSlot<ServiceType>
    {
        const moduleSegment = kebabCaseSlotSegment(options.module);
        const facadeSegment = kebabCaseSlotSegment(options.facadeName);

        if (moduleSegment.length === 0 || facadeSegment.length === 0)
        {
            throw new Error(
                "GlobalServiceSlot.forFacade requires facadeName and module literals that keep at least " +
                "one alphanumeric character — they form the slot key and the not-bound error surface."
            );
        }

        return new GlobalServiceSlot<ServiceType>({
            slotKey: `app.facades.${moduleSegment}.${facadeSegment}`,
            serviceLabel: `${options.facadeName}.*`,
            bootHint:
                "was used before its backing service was bound. " +
                `Bind it in the owning module's boot() with ${options.facadeName}.bind(...).`,
        });
    }

    public bind(service: ServiceType): void
    {
        // The generic already rejects nullable service types; this guard
        // holds the sentinel invariant against values forced past the
        // types (casts, plain JavaScript callers). Binding null would
        // read back as unbound; binding undefined would invert
        // isBound() / get() because only null means unbound.
        if (service === null || service === undefined)
        {
            throw new Error(
                `GlobalServiceSlot.bind received ${service === null ? "null" : "undefined"} for ` +
                `${this.serviceLabel} — a slot holds exactly one non-null service (null is the ` +
                "unbound sentinel). Bind a real instance, or call reset() to unbind."
            );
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
        const globalRecord = globalThis as Record<PropertyKey, unknown>;

        delete globalRecord[this.slotSymbol];
    }

    private readBox(): SlotBox<ServiceType>
    {
        const globalRecord = globalThis as Record<PropertyKey, unknown>;
        const existingBox = globalRecord[this.slotSymbol] as SlotBox<ServiceType> | undefined;

        if (existingBox !== undefined)
        {
            return existingBox;
        }

        const freshBox: SlotBox<ServiceType> = {
            boundService: null,
        };

        globalRecord[this.slotSymbol] = freshBox;

        return freshBox;
    }
}
