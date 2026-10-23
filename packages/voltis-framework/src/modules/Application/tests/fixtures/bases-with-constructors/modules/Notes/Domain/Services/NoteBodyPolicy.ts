// The form a note's body is stored in: without the whitespace around
// it. A domain rule, so it takes nothing and touches no database.
export class NoteBodyPolicy
{
    public storedFormOf(body: string): string
    {
        return body.trim();
    }
}
