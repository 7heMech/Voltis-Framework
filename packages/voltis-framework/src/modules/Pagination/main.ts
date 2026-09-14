// The page classes — what the query builder's `paginate()` and
// `paginateByOffset()` resolve to. Immutable values: `through()` maps
// the rows, `toJSON()` is the `{ data, meta }` envelope a response
// serialises.
export { Page } from "@voltis/modules/Pagination/Page";
export { OffsetPage } from "@voltis/modules/Pagination/OffsetPage";

// `as const` vocabulary — the value reference and the type alias share
// one name, so a single import binds both. The Database module's cursor
// codec consumes it; the config file names it as a string literal.
export { CursorProtection } from "@voltis/modules/Pagination/Enums/CursorProtection";

// Settings — the `config/pagination.ts` values as one immutable value,
// a constructor token for framework registration and injection.
export { PaginationSettings } from "@voltis/modules/Pagination/PaginationSettings";

// Errors — `PaginationError` is the family base; catching it via a
// single `{ exceptions: [PaginationError], handler: ... }` mapping
// covers every pagination mechanism failure.
export { PaginationError } from "@voltis/modules/Pagination/Errors/PaginationError";
export { PaginationConfigInvalidError } from "@voltis/modules/Pagination/Errors/PaginationConfigInvalidError";
export { PageInvariantError } from "@voltis/modules/Pagination/Errors/PageInvariantError";

// Types — the branded cursor userland carries between pages (a plain
// string cannot pose as one), the fields a page is built from, the
// envelope a page serialises to, and the shape `config/pagination.ts`
// is annotated with.
export type { Cursor } from "@voltis/modules/Pagination/Types/Cursor";
export type { PageFields } from "@voltis/modules/Pagination/Page";
export type { OffsetPageFields } from "@voltis/modules/Pagination/OffsetPage";
export type { PageMeta, PageEnvelope } from "@voltis/modules/Pagination/Types/PageEnvelope";
export type { OffsetPageMeta, OffsetPageEnvelope } from "@voltis/modules/Pagination/Types/OffsetPageEnvelope";
export type { PaginationConfigShape } from "@voltis/modules/Pagination/Config/PaginationConfig";
export type { PaginationSettingsFields } from "@voltis/modules/Pagination/PaginationSettings";
