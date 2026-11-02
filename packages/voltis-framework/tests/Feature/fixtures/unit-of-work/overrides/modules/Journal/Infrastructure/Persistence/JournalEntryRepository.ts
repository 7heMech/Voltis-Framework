// Composed over `minimal-app` as `modules/Journal/Infrastructure/Persistence/JournalEntryRepository.ts`.
import { TableRepository } from "../../../../shared/Infrastructure/Persistence/TableRepository";
import { journalEntries } from "./Schema/JournalEntriesTable";

// The journal's entries, which a request or a command stages and never
// commits.
export class JournalEntryRepository extends TableRepository<typeof journalEntries>
{
    protected readonly table = journalEntries;
}
