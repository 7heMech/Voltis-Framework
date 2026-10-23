import { Handler } from "../../../../../shared/Application/Handlers/Handler";
import { Note } from "../../../Domain/Entities/Note";
import { NoteBodyPolicy } from "../../../Domain/Services/NoteBodyPolicy";
import type { NoteRepositoryInterface } from "../../Contracts/NoteRepositoryInterface";
import type { SaveNoteAction } from "./SaveNoteAction";

// A handler with a constructor of its own, for dependencies of its own:
// the base takes no constructor arguments, so it calls super() bare.
export class SaveNoteHandler extends Handler
{
    public constructor(
        private readonly notes: NoteRepositoryInterface,
        private readonly bodyPolicy: NoteBodyPolicy,
    )
    {
        super();
    }

    public async handle(action: SaveNoteAction): Promise<number>
    {
        const note = Note.create(this.bodyPolicy.storedFormOf(action.body));

        this.notes.stage(note);
        await this.commit();

        return note.getId();
    }
}
