import { GlobalServiceSlot } from "@voltis/modules/Container/GlobalSlots/GlobalServiceSlot";
import { DomainBridge } from "@voltis/modules/Database/Orm/Internal/DomainBridge";
import { PersistedSubject } from "@voltis/modules/Database/Orm/Internal/PersistedSubject";
import type { UnitOfWorkEngine } from "@voltis/modules/Database/Orm/UnitOfWork/UnitOfWorkEngine";

/**
 * Global slot for the unit-of-work engine — see
 * {@link GlobalServiceSlot} for the cross-bundle `Symbol.for` rationale
 * every accessor shares.
 *
 * The consumers have no wiring path: repositories and the commit
 * methods on the application's base classes are inherited by userland
 * classes whose constructors the container never sees from the base.
 * The engine is internal, so the slot is never mirrored by a container
 * registration: that would reserve the type name for nothing userland
 * names. No lazy-init fallback: the engine needs the validated
 * `database.orm` settings, so a read before `DatabaseFrameworkModule`
 * binds it fails loud.
 *
 * Binding the engine also binds the Domain module's entity-ownership
 * seam to it, so an entity constructed inside a request is claimed by
 * that request's unit of work; resetting the engine resets the seam,
 * so `FrameworkGlobalsReset` covers both through this one reset.
 */
const unitOfWorkEngineSlot = new GlobalServiceSlot<UnitOfWorkEngine>({
    slotKey: "voltis.framework.GlobalUnitOfWorkEngineAccessor.slot",
    serviceLabel: "The unit of work (repositories, commit(), transactional())",
    bootHint:
        "was used before the Database module finished its boot. " +
        "Ensure the Application has been instantiated (and 'config/database.ts' exists) " +
        "before staging or committing.",
});

export function setGlobalUnitOfWorkEngine(unitOfWorkEngine: UnitOfWorkEngine): void
{
    unitOfWorkEngineSlot.bind(unitOfWorkEngine);
    DomainBridge.bindEntityOwnership((entity) => unitOfWorkEngine.claim(entity, PersistedSubject.classNameOf(entity)));
}

export function getGlobalUnitOfWorkEngine(): UnitOfWorkEngine
{
    return unitOfWorkEngineSlot.get();
}

export function hasGlobalUnitOfWorkEngine(): boolean
{
    return unitOfWorkEngineSlot.isBound();
}

export function resetGlobalUnitOfWorkEngine(): void
{
    unitOfWorkEngineSlot.reset();
    DomainBridge.resetEntityOwnership();
}
