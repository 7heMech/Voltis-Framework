import type { ExceptionConstructor } from "#voltis/modules/ExceptionHandling/Types/ExceptionConstructor";
import { DuplicateExceptionMappingError } from "#voltis/modules/ExceptionHandling/DuplicateExceptionMappingError";
import { readConstructorName } from "#voltis/modules/ExceptionHandling/readConstructorName";
import { ThrownValueDescriber } from "#voltis/modules/ExceptionHandling/ThrownValueDescriber";

/**
 * One entry in an `ExceptionHandlerIndex`. Maps one or more exception
 * classes to a single handler reference. Generic over the handler
 * constructor type so each channel keeps its own handler base class
 * without leaking through this neutral primitive — HTTP supplies
 * `HttpExceptionHandlerConstructor`, future channels supply their own.
 */
export type ExceptionHandlerIndexEntry<HandlerConstructor> = {
    readonly exceptions: ReadonlyArray<ExceptionConstructor>;
    readonly handler: HandlerConstructor;
};

/**
 * Channel-agnostic exception-class → handler dispatch index.
 *
 * **Construction.** Every entry is flattened into a single
 * `Map<ExceptionConstructor, HandlerConstructor>`. Duplicate registrations
 * (the same exception class appearing in two entries — even pointing at
 * the same handler) are rejected with `DuplicateExceptionMappingError`.
 *
 * **Lookup.** `findHandlerFor(error)` walks the thrown exception's
 * prototype chain starting at its constructor and returns the first
 * registered ancestor it finds — the **closest registered ancestor wins**.
 * Specific classes automatically beat their base classes regardless of
 * registration order, so userland never has to think about ordering.
 *
 * **Minification safety — dispatch.** Identity-based throughout: keys are
 * constructor references (not names) and the prototype walk uses
 * `Object.getPrototypeOf` against those same references. The same
 * mechanism `instanceof` relies on, which is why dispatch survives
 * minification builds regardless of how class names are mangled.
 *
 * **Minification safety — error messages.** `DuplicateExceptionMappingError`
 * names the conflicting classes and handlers in its message via
 * `readConstructorName`, which checks `displayName` before `.name`.
 * In development and test builds `.name` is always readable. In a
 * minified production bundle, names may be mangled to single letters;
 * set a static `displayName` property on your handler and exception
 * classes to preserve readable diagnostics.
 *
 * Used by each channel's resolver: `GlobalExceptionResolver` for HTTP,
 * and the console's and jobs' own. Each channel constructs its own index
 * over its own handler type.
 */
export class ExceptionHandlerIndex<HandlerConstructor>
{
    private readonly handlerByExceptionClass: ReadonlyMap<ExceptionConstructor, HandlerConstructor>;

    public constructor(entries: readonly ExceptionHandlerIndexEntry<HandlerConstructor>[])
    {
        this.handlerByExceptionClass = this.buildIndex(entries);
    }

    /**
     * Walk the thrown exception's prototype chain looking for the closest
     * registered ancestor. Returns the matching handler reference, or
     * `null` when no ancestor is registered or the thrown value is a
     * non-object (string, number, null, undefined).
     */
    public findHandlerFor(error: unknown): HandlerConstructor | null
    {
        if (error === null || typeof error !== "object")
        {
            return null;
        }

        // Read without trusting the value: a `constructor` getter, or a
        // revoked proxy, can throw, and dispatch must never fail on it.
        let currentClass: unknown = ThrownValueDescriber.constructorOf(error);

        while (currentClass !== null && currentClass !== undefined)
        {
            const handler = this.handlerByExceptionClass.get(currentClass as ExceptionConstructor);

            if (handler !== undefined)
            {
                return handler;
            }

            currentClass = ExceptionHandlerIndex.parentClassOf(currentClass as object);
        }

        return null;
    }

    /**
     * The class `currentClass` extends, or `null` when it extends none or
     * its prototype cannot be read: a revoked proxy throws on the read, and
     * a walk that met one ends there, matching no handler beyond it.
     */
    private static parentClassOf(currentClass: object): unknown
    {
        try
        {
            return Object.getPrototypeOf(currentClass);
        }
        catch
        {
            return null;
        }
    }

    /**
     * Number of distinct exception classes registered. Useful for tests
     * and diagnostics — not a hot path.
     */
    public get size(): number
    {
        return this.handlerByExceptionClass.size;
    }

    /**
     * Flatten all entries into a single class-keyed index. Same exception
     * class declared on two different entries — even pointing at the same
     * handler — is rejected loudly so the user fixes the redundancy at
     * boot rather than discovering it at runtime.
     */
    private buildIndex(
        entries: readonly ExceptionHandlerIndexEntry<HandlerConstructor>[]
    ): ReadonlyMap<ExceptionConstructor, HandlerConstructor>
    {
        const index = new Map<ExceptionConstructor, HandlerConstructor>();

        for (const entry of entries)
        {
            for (const ExceptionClass of entry.exceptions)
            {
                const existingHandler = index.get(ExceptionClass);

                if (existingHandler !== undefined)
                {
                    throw new DuplicateExceptionMappingError(
                        readConstructorName(ExceptionClass),
                        readConstructorName(existingHandler),
                        readConstructorName(entry.handler)
                    );
                }

                index.set(ExceptionClass, entry.handler);
            }
        }

        return index;
    }
}
