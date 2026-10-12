import { GlobalServiceSlot } from "@voltis/modules/Container/GlobalSlots/GlobalServiceSlot";
import type { UnitOfWork } from "@voltis/modules/Database/Orm/UnitOfWork/UnitOfWork";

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
 */
const unitOfWorkSlot = new GlobalServiceSlot<UnitOfWork>({
    slotKey: "voltis.framework.GlobalUnitOfWorkAccessor.slot",
    serviceLabel: "The unit of work (repositories, commit(), transactional())",
    bootHint:
        "was used before the Database module finished its boot. " +
        "Ensure the Application has been instantiated (and 'config/database.ts' exists) " +
        "before staging or committing.",
});

export function setGlobalUnitOfWork(unitOfWork: UnitOfWork): void
{
    unitOfWorkSlot.bind(unitOfWork);
}

export function getGlobalUnitOfWork(): UnitOfWork
{
    return unitOfWorkSlot.get();
}

export function hasGlobalUnitOfWork(): boolean
{
    return unitOfWorkSlot.isBound();
}

export function resetGlobalUnitOfWork(): void
{
    unitOfWorkSlot.reset();
}
