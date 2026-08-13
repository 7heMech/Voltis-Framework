/**
 * Stubs for `create:facade` — a slot-backed static facade mirroring the
 * framework's own `Hash` / `Lockbox` shape: a plain-named abstract
 * class whose typed statics delegate per call to a module-private
 * slot built with `GlobalServiceSlot.forFacade` (which derives the
 * slot key, service label, and boot hint from the two emitted names).
 * The service type is a TODO `object` alias — the widest type the
 * slot's non-nullable `ServiceType` constraint accepts — so the file
 * compiles immediately after generation; swapping the alias for the
 * real import fixes every signature at once.
 *
 * The `--helper` variant is composed from the base stub plus a
 * file-local helper section, so the two can never drift apart.
 */
export const facadeStub: string = `import { GlobalServiceSlot } from 'voltis/container';

// TODO: replace this alias with the concrete service this facade fronts, e.g.:
// import { {{ className }}Service } from '@modules/...';
type {{ className }}Service = object;

/**
 * Static facade for the {{ className }} service. Bind the backing
 * instance once, eagerly, in the owning module's boot() hook:
 *
 *   {{ className }}.bind(await container.resolve({{ className }}Service));
 *
 * Facades front process-wide singletons only. Never front a
 * request-scoped service — resolved without a request store it silently
 * degrades to a fresh instance per call. Per-request state belongs on
 * the Context.
 */
export abstract class {{ className }}
{
    public static readonly displayName: string = '{{ className }}';

    private static readonly slot = GlobalServiceSlot.forFacade<{{ className }}Service>({
        facadeName: '{{ className }}',
        module: '{{ slotModule }}',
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
