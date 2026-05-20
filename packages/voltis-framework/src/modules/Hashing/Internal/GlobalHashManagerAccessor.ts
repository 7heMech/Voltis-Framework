import type { HashManager } from "@voltis/modules/Hashing/HashManager";

/**
 * Cross-bundle global slot for the `HashManager` singleton owned by
 * the Hashing module. Mirrors `Logging/GlobalLoggerAccessor` and
 * `DateTime/Internal/GlobalClockAccessor`.
 *
 * The slot lives on `globalThis` under a stable `Symbol.for(...)` key
 * because the framework bundle and userland config files can each
 * carry their own physical copy of `@voltis/modules/Hashing/*` at
 * runtime (the bundle inlines them; `config/*.ts` re-imports them via
 * dynamic `import()` against the workspace graph). The Symbol lookup
 * collapses both copies onto the same slot, so `Hash.make()` from
 * userland and from inside the bundle always reaches the same
 * `HashManager`.
 *
 * Unlike `Clock`, there is no lazy-init fallback: the manager requires
 * the resolved `hashing.*` config tree to construct its drivers, and
 * that tree isn't available until config loading has finished. Reading
 * the accessor before `HashingFrameworkModule.register` has bound a
 * manager fails loud — the alternative is silently producing weak
 * hashes against default parameters, which is exactly the kind of
 * failure mode the framework is built to prevent.
 */
const GLOBAL_HASH_MANAGER_SLOT_KEY = Symbol.for("voltis.framework.GlobalHashManagerAccessor.slot");

type GlobalHashManagerSlot = {
    boundManager: HashManager | null;
};

function readSlot(): GlobalHashManagerSlot
{
    const globalRecord = globalThis as Record<PropertyKey, unknown>;
    const existingSlot = globalRecord[GLOBAL_HASH_MANAGER_SLOT_KEY] as GlobalHashManagerSlot | undefined;

    if (existingSlot !== undefined)
    {
        return existingSlot;
    }

    const freshSlot: GlobalHashManagerSlot = {
        boundManager: null,
    };

    globalRecord[GLOBAL_HASH_MANAGER_SLOT_KEY] = freshSlot;

    return freshSlot;
}

export function setGlobalHashManager(manager: HashManager): void
{
    readSlot().boundManager = manager;
}

export function getGlobalHashManager(): HashManager
{
    const boundManager = readSlot().boundManager;

    if (boundManager === null)
    {
        throw new Error(
            "Hash.* / HashManager was used before the Hashing module finished its boot. " +
            "Ensure the Application has been instantiated (and 'config/hashing.ts' exists) " +
            "before reading any Hash.* method."
        );
    }

    return boundManager;
}

export function hasGlobalHashManager(): boolean
{
    return readSlot().boundManager !== null;
}

export function resetGlobalHashManager(): void
{
    const globalRecord = globalThis as Record<PropertyKey, unknown>;
    delete globalRecord[GLOBAL_HASH_MANAGER_SLOT_KEY];
}
