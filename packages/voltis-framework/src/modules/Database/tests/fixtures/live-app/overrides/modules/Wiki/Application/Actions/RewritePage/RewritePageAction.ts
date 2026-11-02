// Composed over `live-app` as `modules/Wiki/Application/Actions/RewritePage/RewritePageAction.ts`.

// Rewrite a page's body, from the version its editor saw.
export class RewritePageAction
{
    public constructor(
        public readonly pageId: number,
        public readonly body: string,
        public readonly expectedVersion: string,
    )
    {
    }
}
