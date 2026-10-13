import type { PersistenceRecord } from "@voltis/modules/Database/Orm/Types/PersistenceRecord";

/**
 * A tracked object with its record. The request scope's identity map and
 * the process-wide persistence registry hold the same entry, so every
 * object the identity map holds comes with its record, and a record is
 * replaced for both by assigning `record` here — never by registering a
 * second entry for the object.
 */
export type TrackedObjectEntry = {
    readonly trackedObject: object;
    record: PersistenceRecord;
};
