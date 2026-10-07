/**
 * Anything with a query-builder page's `through()`. Pages are typed
 * structurally here because the Http module may not name the
 * Pagination module's types.
 *
 * `through` is a function-typed property rather than a method on
 * purpose: a method's parameters are compared bivariantly, which would
 * let a page of bare rows through a resource typed to a loaded shape.
 * As a property, the page's row type must satisfy `Item`.
 */
export type MappablePage<Item> = {
    readonly through: <Mapped>(mapper: (item: Item, index: number) => Mapped) => unknown;
};
