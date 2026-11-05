// Composed over `live-app` as `modules/Audit/Infrastructure/Persistence/AuditEntryRepository.ts`.
import { TableRepository } from "../../../../shared/Infrastructure/Persistence/TableRepository";
import { auditEntries } from "./Schema/AuditEntriesTable";

// The audit trail's rows, which the listeners stage and commit themselves.
export class AuditEntryRepository extends TableRepository<typeof auditEntries>
{
    protected readonly table = auditEntries;
}
