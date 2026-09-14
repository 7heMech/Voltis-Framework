/**
 * The query parameter names that position a request-driven page: `page`
 * and `size` for a numbered page; `size`, `after` and `before` for a
 * keyset walk. Links are written with these names, so a rename reaches
 * every link at once — two paginators on one page can each own their
 * names.
 */
export type PaginationParameterNames = {
    readonly page: string;
    readonly size: string;
    readonly after: string;
    readonly before: string;
};
