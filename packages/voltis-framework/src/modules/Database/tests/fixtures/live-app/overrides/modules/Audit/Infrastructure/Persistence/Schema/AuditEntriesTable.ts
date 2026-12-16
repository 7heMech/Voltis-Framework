// Composed over `live-app` as `modules/Audit/Infrastructure/Persistence/Schema/AuditEntriesTable.ts`.
import { idPrimaryKey, table, text } from "#voltis/modules/Database/main";

// The audit trail. The dispatching test owns creating the table.
export const auditEntries = table("voltis_live_events_audit_entries", {
    id: idPrimaryKey(),
    note: text(),
});
