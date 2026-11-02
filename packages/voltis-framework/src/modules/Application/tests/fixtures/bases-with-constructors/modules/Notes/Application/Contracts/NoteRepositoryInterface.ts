import type { AggregateRepositoryContract } from "@voltis/modules/Application/main";

import type { Note } from "../../Domain/Entities/Note";

// The notes the Application layer changes, in the repository's own
// verbs: NoteRepository implements it, and the container binds the two.
export interface NoteRepositoryInterface extends AggregateRepositoryContract<Note>
{
}
