// Composed over `live-app` as `modules/Wiki/Application/Queries/ShowPage/ShowPageQuery.ts`.

// Show the page with this id.
export class ShowPageQuery
{
    public constructor(public readonly pageId: number)
    {
    }
}
