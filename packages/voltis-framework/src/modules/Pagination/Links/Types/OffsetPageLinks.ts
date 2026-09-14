/**
 * The absolute URLs for numbered navigation. `first` always exists —
 * page 1 does; `previous` and `next` follow the page's own flags; `last`
 * is `null` exactly when the page carries no total.
 */
export type OffsetPageLinks = {
    readonly first: string;
    readonly previous: string | null;
    readonly next: string | null;
    readonly last: string | null;
};
