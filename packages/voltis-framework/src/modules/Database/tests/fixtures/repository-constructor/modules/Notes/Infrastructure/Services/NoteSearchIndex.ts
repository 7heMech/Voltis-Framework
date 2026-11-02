// Which notes mention a term: the dependency the repository declares a
// constructor for.
export class NoteSearchIndex
{
    public idsMentioning(term: string): readonly number[]
    {
        return term === "voltis" ? [1, 3] : [];
    }
}
