// Composed over `live-app` as `modules/Ledger/Infrastructure/Persistence/Schema/AccountsTable.ts`.
import { idPrimaryKey, table, text } from "#voltis/modules/Database/main";

// The ledger's accounts. The dispatching test owns creating the table.
export const accounts = table("voltis_live_events_accounts", {
    id: idPrimaryKey(),
    owner: text(),
});
