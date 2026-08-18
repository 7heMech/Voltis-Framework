/**
 * Stubs for `create:facade` — a slot-backed static facade mirroring the
 * framework's own `Hash` / `Lockbox` shape: a plain-named abstract
 * class whose typed statics delegate per call to a module-private slot
 * (which derives the slot key, service label, and boot hint from the
 * two emitted names). Two families, chosen by lifetime:
 *
 * - the singleton stub builds on `GlobalServiceSlot.forFacade` and
 *   binds a service instance at boot;
 * - the request-scoped stub (`--request-scoped`) builds on
 *   `RequestScopedServiceSlot.forFacade` and binds a token/container
 *   recipe, resolving per call through the active request scope.
 *
 * Both declare a `lifetime` marker from the `Lifetime` const and pass
 * it into `forFacade`, so a marker that disagrees with the slot
 * primitive fails at compile time and loud at class-definition time.
 * The service type is a TODO `object` alias — the widest type the
 * slot's non-nullable `ServiceType` constraint accepts — so the file
 * compiles immediately after generation; swapping the alias for the
 * real import fixes every signature at once.
 *
 * The `--helper` variants are composed from the base stubs plus
 * file-local helper sections, so the pairs can never drift apart.
 */
export const facadeStub: string = `import { GlobalServiceSlot, Lifetime } from 'voltis/container';

// TODO: replace this alias with the concrete service this facade fronts, e.g.:
// import { {{ className }}Service } from '@modules/...';
type {{ className }}Service = object;

/**
 * Static facade for the {{ className }} service. Bind the backing
 * instance once, eagerly, in the owning module's boot() hook:
 *
 *   {{ className }}.bind(await container.resolve({{ className }}Service));
 *
 * This facade fronts a process-wide singleton. For a per-request
 * service, generate with --request-scoped instead — GlobalServiceSlot
 * must never front one, because resolved without a request store it
 * silently degrades to a fresh instance per call.
 */
export abstract class {{ className }}
{
    public static readonly displayName: string = '{{ className }}';

    // The declared lifetime — fed into forFacade below, which validates it
    // against the slot primitive so the two can never drift apart. The bare
    // declaration is deliberate: only the INFERRED literal type satisfies
    // forFacade's option, so annotating it \`: Lifetime\` (or casting) would
    // disarm the drift guard.
    public static readonly lifetime = Lifetime.SINGLETON;

    private static readonly slot = GlobalServiceSlot.forFacade<{{ className }}Service>({
        facadeName: '{{ className }}',
        module: '{{ slotModule }}',
        lifetime: {{ className }}.lifetime,
    });

    /**
     * Replace the bound service — once from the module's boot() hook,
     * and from tests to inject a stub.
     */
    public static bind(service: {{ className }}Service): void
    {
        {{ className }}.slot.bind(service);
    }

    /** The currently bound service — the escape hatch typed statics delegate through. */
    public static current(): {{ className }}Service
    {
        return {{ className }}.slot.get();
    }

    /** Clear the bound service — test teardown's counterpart to bind(). */
    public static reset(): void
    {
        {{ className }}.slot.reset();
    }

    // TODO: add hand-typed statics that delegate to the bound service, e.g.:
    //
    // public static async total(): Promise<number>
    // {
    //     return {{ className }}.current().total();
    // }
}
`;

const helperSection: string = `
/**
 * Helper twin of the {{ className }} facade — returns the bound
 * service for direct call-through.
 */
export function {{ helperName }}(): {{ className }}Service
{
    return {{ className }}.current();
}
`;

export const facadeWithHelperStub: string = facadeStub + helperSection;

export const requestScopedFacadeStub: string = `import { Lifetime, RequestScopedServiceSlot } from 'voltis/container';
import type { ServiceContainer, ServiceToken } from 'voltis/container';

// TODO: replace this alias with the concrete service this facade fronts, e.g.:
// import { {{ className }}Service } from '@modules/...';
type {{ className }}Service = object;

/**
 * Request-scoped static facade for the {{ className }} service.
 * Register the backing service request-scoped in the owning module's
 * register() hook, then bind the facade's recipe once in boot():
 *
 *   container.requestScoped({{ className }}Service, {{ className }}Service);
 *   {{ className }}.bind({{ className }}Service, container);
 *
 * Reads resolve through the active request scope: within one request or
 * console command every call returns the same instance, concurrent
 * invocations never observe each other's, and a call outside any scope
 * — or after the request has settled (streamed responses settle when
 * the stream ends, so producers keep a live scope) — fails loud rather
 * than leaking across invocations.
 */
export abstract class {{ className }}
{
    public static readonly displayName: string = '{{ className }}';

    // The declared lifetime — fed into forFacade below, which validates it
    // against the slot primitive so the two can never drift apart. The bare
    // declaration is deliberate: only the INFERRED literal type satisfies
    // forFacade's option, so annotating it \`: Lifetime\` (or casting) would
    // disarm the drift guard.
    public static readonly lifetime = Lifetime.REQUEST_SCOPED;

    private static readonly slot = RequestScopedServiceSlot.forFacade<{{ className }}Service>({
        facadeName: '{{ className }}',
        module: '{{ slotModule }}',
        lifetime: {{ className }}.lifetime,
    });

    /**
     * Install the recipe — which token to resolve and which container
     * to resolve it through — once from the module's boot() hook.
     */
    public static bind(serviceToken: ServiceToken<{{ className }}Service>, container: ServiceContainer): void
    {
        {{ className }}.slot.bind(serviceToken, container);
    }

    /** The current request's instance — the escape hatch typed statics delegate through. */
    public static async current(): Promise<{{ className }}Service>
    {
        return {{ className }}.slot.get();
    }

    /** Clear the bound recipe — test teardown's counterpart to bind(). */
    public static reset(): void
    {
        {{ className }}.slot.reset();
    }

    // TODO: add hand-typed statics that delegate to the current instance, e.g.:
    //
    // public static async total(): Promise<number>
    // {
    //     return (await {{ className }}.current()).total();
    // }
}
`;

const requestScopedHelperSection: string = `
/**
 * Helper twin of the {{ className }} facade — returns the current
 * request's instance for direct call-through.
 */
export async function {{ helperName }}(): Promise<{{ className }}Service>
{
    return {{ className }}.current();
}
`;

export const requestScopedFacadeWithHelperStub: string = requestScopedFacadeStub + requestScopedHelperSection;
