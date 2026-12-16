import type { MutableRow } from "#voltis/modules/Database/main";

import { TableRepository } from "../../../../shared/Infrastructure/Persistence/TableRepository";
import { NoteSearchIndex } from "../Services/NoteSearchIndex";
import { notes } from "./Schema/NotesTable";

// A repository with a constructor of its own, for a dependency of its
// own: the base takes no constructor arguments, so it calls super() bare.
export class NoteRepository extends TableRepository<typeof notes>
{
    protected readonly table = notes;

    private readonly searchIndex: NoteSearchIndex;

    public constructor(searchIndex: NoteSearchIndex)
    {
        super();
        this.searchIndex = searchIndex;
    }

    public async mentioning(term: string): Promise<readonly MutableRow<typeof notes>[]>
    {
        return await this.findMany(this.searchIndex.idsMentioning(term));
    }
}
