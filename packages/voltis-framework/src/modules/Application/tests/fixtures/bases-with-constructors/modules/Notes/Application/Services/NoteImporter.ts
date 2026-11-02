import { Service } from "../../../../shared/Application/Services/Service";
import { Note } from "../../Domain/Entities/Note";
import { NoteBodyPolicy } from "../../Domain/Services/NoteBodyPolicy";
import type { NoteRepositoryInterface } from "../Contracts/NoteRepositoryInterface";

// An application service with a constructor of its own: it imports
// notes in one transaction, so all of them stand or none does.
export class NoteImporter extends Service
{
    public constructor(
        private readonly notes: NoteRepositoryInterface,
        private readonly bodyPolicy: NoteBodyPolicy,
    )
    {
        super();
    }

    public async import(bodies: readonly string[]): Promise<readonly number[]>
    {
        return await this.transactional(async () =>
        {
            const imported = bodies.map((body) => Note.create(this.bodyPolicy.storedFormOf(body)));

            for (const note of imported)
            {
                this.notes.stage(note);
            }

            await this.commit();

            return imported.map((note) => note.getId());
        });
    }
}
