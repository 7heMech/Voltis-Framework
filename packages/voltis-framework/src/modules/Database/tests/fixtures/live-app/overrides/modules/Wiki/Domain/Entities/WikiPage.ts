// Composed over `live-app` as `modules/Wiki/Domain/Entities/WikiPage.ts`.
import { Identity } from "#voltis/modules/Domain/main";

import { AggregateRoot } from "../../../../shared/Domain/AggregateRoot";

// A wiki page: a slug that names it, and a body its editors rewrite. Its
// id is the database's, filled in by the commit that inserts it, so a
// new page's id is pending until then.
export class WikiPage extends AggregateRoot<number>
{
    private readonly slug: string;
    private body: string;

    private constructor(identity: Identity<number>, slug: string, body: string)
    {
        super(identity);
        this.slug = slug;
        this.body = body;
    }

    public static create(slug: string, body: string): WikiPage
    {
        return new WikiPage(Identity.pending(), slug, body);
    }

    public static reconstitute(id: number, slug: string, body: string): WikiPage
    {
        return new WikiPage(Identity.of(id), slug, body);
    }

    public getSlug(): string
    {
        return this.slug;
    }

    public getBody(): string
    {
        return this.body;
    }

    public rewrite(body: string): void
    {
        this.body = body;
    }
}
