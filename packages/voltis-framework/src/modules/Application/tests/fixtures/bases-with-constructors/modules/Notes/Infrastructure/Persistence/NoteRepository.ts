import type { InferInsert, InferRow } from "@voltis/modules/Database/main";

import { AggregateRepository } from "../../../../shared/Infrastructure/Persistence/AggregateRepository";
import type { NoteRepositoryInterface } from "../../Application/Contracts/NoteRepositoryInterface";
import { Note } from "../../Domain/Entities/Note";
import { notes } from "./Schema/NotesTable";

export class NoteRepository extends AggregateRepository<typeof notes, Note> implements NoteRepositoryInterface
{
    protected readonly table = notes;

    protected toDomain(row: InferRow<typeof notes>): Note
    {
        return Note.reconstitute(row.id, row.body);
    }

    protected toRow(note: Note): InferInsert<typeof notes>
    {
        return { body: note.getBody() };
    }
}
