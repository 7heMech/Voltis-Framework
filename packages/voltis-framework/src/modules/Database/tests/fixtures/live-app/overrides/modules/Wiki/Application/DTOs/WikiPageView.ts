// Composed over `live-app` as `modules/Wiki/Application/DTOs/WikiPageView.ts`.

// A page as its editor sees it, with the version they submit an edit against.
export type WikiPageView = {
    readonly id: number;
    readonly slug: string;
    readonly body: string;
    readonly version: string;
};
