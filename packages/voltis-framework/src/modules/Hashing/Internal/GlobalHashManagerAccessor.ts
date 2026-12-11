import { GlobalServiceSlot } from "#voltis/modules/Container/GlobalSlots/GlobalServiceSlot";
import type { HashManager } from "#voltis/modules/Hashing/HashManager";

/**
 * Global slot for the `HashManager` singleton owned by the Hashing
 * module — see {@link GlobalServiceSlot} for the cross-bundle
 * `Symbol.for` rationale every accessor shares.
 *
 * No lazy-init fallback: the manager requires the resolved `hashing.*`
 * config tree to construct its drivers, and that tree isn't available
 * until config loading has finished. Reading the accessor before
 * `HashingFrameworkModule.register` has bound a manager fails loud —
 * the alternative is silently producing weak hashes against default
 * parameters, which is exactly the kind of failure mode the framework
 * is built to prevent.
 */
const hashManagerSlot = new GlobalServiceSlot<HashManager>({
    slotKey: "voltis.framework.GlobalHashManagerAccessor.slot",
    serviceLabel: "Hash.* / HashManager",
    bootHint:
        "was used before the Hashing module finished its boot. " +
        "Ensure the Application has been instantiated (and 'config/hashing.ts' exists) " +
        "before reading any Hash.* method.",
});

export function setGlobalHashManager(manager: HashManager): void
{
    hashManagerSlot.bind(manager);
}

export function getGlobalHashManager(): HashManager
{
    return hashManagerSlot.get();
}

export function hasGlobalHashManager(): boolean
{
    return hashManagerSlot.isBound();
}

export function resetGlobalHashManager(): void
{
    hashManagerSlot.reset();
}
