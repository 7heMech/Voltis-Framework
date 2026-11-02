// Composed over `minimal-app` as `modules/Journal/Infrastructure/Persistence/Schema/JournalEntriesTable.ts`.
import { idPrimaryKey, table, text } from "@voltis/modules/Database/main";

// The journal's entries. The app has no database: nothing here commits,
// so the table is only the declaration the unit of work stages rows of.
export const journalEntries = table("journal_entries", {
    id: idPrimaryKey(),
    title: text(),
});
