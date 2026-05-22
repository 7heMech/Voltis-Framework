import type { EncryptionManager } from "@voltis/modules/Encryption/EncryptionManager";

/**
 * Cross-bundle global slot for the `EncryptionManager` singleton
 * owned by the Encryption module. Mirrors `Hashing/Internal/
 * GlobalHashManagerAccessor` exactly — same Symbol-keyed-on-globalThis
 * pattern, same "fail loud if read pre-boot" posture.
 *
 * The slot lives on `globalThis` under a stable `Symbol.for(...)` key
 * because the framework bundle and userland config files can each
 * carry their own physical copy of `@voltis/modules/Encryption/*` at
 * runtime (the bundle inlines them; `config/*.ts` re-imports them via
 * dynamic `import()` against the workspace graph). The Symbol lookup
 * collapses both copies onto the same slot, so `Lockbox.encrypt()`
 * from userland and from inside the bundle always reaches the same
 * `EncryptionManager`.
 *
 * No lazy-init fallback: the manager requires the resolved
 * `encryption.*` config tree and a parsed APP_KEY to construct its
 * drivers, and neither is available until config loading has
 * finished. Reading the accessor before
 * `EncryptionFrameworkModule.register` has bound a manager fails
 * loud — the alternative is silently producing payloads under
 * default parameters the developer never chose.
 */
const GLOBAL_ENCRYPTION_MANAGER_SLOT_KEY = Symbol.for("voltis.framework.GlobalEncryptionManagerAccessor.slot");

type GlobalEncryptionManagerSlot = {
    boundManager: EncryptionManager | null;
};

function readSlot(): GlobalEncryptionManagerSlot
{
    const globalRecord = globalThis as Record<PropertyKey, unknown>;
    const existingSlot = globalRecord[GLOBAL_ENCRYPTION_MANAGER_SLOT_KEY] as GlobalEncryptionManagerSlot | undefined;

    if (existingSlot !== undefined)
    {
        return existingSlot;
    }

    const freshSlot: GlobalEncryptionManagerSlot = {
        boundManager: null,
    };

    globalRecord[GLOBAL_ENCRYPTION_MANAGER_SLOT_KEY] = freshSlot;

    return freshSlot;
}

export function setGlobalEncryptionManager(manager: EncryptionManager): void
{
    readSlot().boundManager = manager;
}

export function getGlobalEncryptionManager(): EncryptionManager
{
    const boundManager = readSlot().boundManager;

    if (boundManager === null)
    {
        throw new Error(
            "Lockbox.* / EncryptionManager was used before the Encryption module finished its boot. " +
            "Ensure the Application has been instantiated (and 'config/encryption.ts' exists, plus " +
            "APP_KEY is set in '.env') before reading any Lockbox.* method."
        );
    }

    return boundManager;
}

export function hasGlobalEncryptionManager(): boolean
{
    return readSlot().boundManager !== null;
}

export function resetGlobalEncryptionManager(): void
{
    const globalRecord = globalThis as Record<PropertyKey, unknown>;
    delete globalRecord[GLOBAL_ENCRYPTION_MANAGER_SLOT_KEY];
}
