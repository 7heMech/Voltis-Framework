/** What a `ViewRenderHarness` render gave: the HTML, and what the `View` channel logged while it rendered. */
export type RenderedPage = {
    readonly html: string;
    readonly viewRecords: readonly {
        readonly level: string;
        readonly message: string;
        readonly context: Readonly<Record<string, unknown>>;
    }[];
};
