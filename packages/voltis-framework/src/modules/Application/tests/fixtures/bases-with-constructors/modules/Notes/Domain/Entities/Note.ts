import { Identity } from "@voltis/modules/Domain/main";

import { AggregateRoot } from "../../../../shared/Domain/AggregateRoot";

// A note. Its id is the database's, filled in by the commit that inserts
// it, so a new note's id is pending until then.
export class Note extends AggregateRoot<number>
{
    private readonly body: string;

    private constructor(identity: Identity<number>, body: string)
    {
        super(identity);
        this.body = body;
    }

    public static create(body: string): Note
    {
        return new Note(Identity.pending(), body);
    }

    public static reconstitute(id: number, body: string): Note
    {
        return new Note(Identity.of(id), body);
    }

    public getBody(): string
    {
        return this.body;
    }
}
