import { GlobalServiceSlot } from "@voltis/modules/Container/GlobalSlots/GlobalServiceSlot";
import type { EncryptionManager } from "@voltis/modules/Encryption/EncryptionManager";

/**
 * Global slot for the `EncryptionManager` singleton owned by the
 * Encryption module — see {@link GlobalServiceSlot} for the
 * cross-bundle `Symbol.for` rationale every accessor shares.
 *
 * No lazy-init fallback: the manager requires the resolved
 * `encryption.*` config tree and a parsed APP_KEY to construct its
 * drivers, and neither is available until config loading has finished.
 * Reading the accessor before `EncryptionFrameworkModule.register` has
 * bound a manager fails loud — the alternative is silently producing
 * payloads under default parameters the developer never chose.
 */
const encryptionManagerSlot = new GlobalServiceSlot<EncryptionManager>({
    slotKey: "voltis.framework.GlobalEncryptionManagerAccessor.slot",
    serviceLabel: "Lockbox.* / EncryptionManager",
    bootHint:
        "was used before the Encryption module finished its boot. " +
        "Ensure the Application has been instantiated (and 'config/encryption.ts' exists, plus " +
        "APP_KEY is set in '.env') before reading any Lockbox.* method.",
});

export function setGlobalEncryptionManager(manager: EncryptionManager): void
{
    encryptionManagerSlot.bind(manager);
}

export function getGlobalEncryptionManager(): EncryptionManager
{
    return encryptionManagerSlot.get();
}

export function hasGlobalEncryptionManager(): boolean
{
    return encryptionManagerSlot.isBound();
}

export function resetGlobalEncryptionManager(): void
{
    encryptionManagerSlot.reset();
}
