/**
 * Anything with a query-builder page's `through()`. Pages are typed
 * structurally here because the Http module may not name the
 * Pagination module's types.
 *
 * The page's row type must satisfy `Item`: `through`'s mapper is a
 * callback, whose parameter TypeScript compares strictly, so a page of
 * bare rows through a resource typed to a loaded shape is refused.
 */
export type MappablePage<Item> = {
    readonly through: <Mapped>(mapper: (item: Item, index: number) => Mapped) => unknown;
};
