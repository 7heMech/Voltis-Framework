// Composed over `app` as `modules/Zeta/Application/BootTrail.ts`.

/**
 * Where the composed modules record what they did, on `globalThis`
 * under a `Symbol.for` key: the test reads it from outside the composed
 * root, whose modules are another copy of this file.
 */
export class BootTrail
{
    private static readonly KEY: symbol = Symbol.for("voltis.test.KernelEventsHook.trail");

    public static record(entry: string): void
    {
        const globalRecord = globalThis as Record<PropertyKey, unknown>;
        const trail = (globalRecord[BootTrail.KEY] as string[] | undefined) ?? [];

        trail.push(entry);
        globalRecord[BootTrail.KEY] = trail;
    }
}
