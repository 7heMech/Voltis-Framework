// Composed over `live-app` as `modules/Wiki/Application/Actions/WritePage/WritePageAction.ts`.

// Write a new page under this slug, with this body.
export class WritePageAction
{
    public constructor(
        public readonly slug: string,
        public readonly body: string,
    )
    {
    }
}
