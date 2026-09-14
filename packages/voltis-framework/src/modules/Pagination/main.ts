// The page classes — what the query builder's `paginate()` and
// `paginateByOffset()` resolve to. Immutable values: `through()` maps
// the rows, `toJSON()` is the `{ data, meta }` envelope a response
// serialises. The linked pair carry absolute URLs for the pages around
// them — `{ data, meta, links }` — and the numbered one names the URL of
// any page (`url(n)`, `urlRange(start, end)`).
export { Page } from "@voltis/modules/Pagination/Page";
export { OffsetPage } from "@voltis/modules/Pagination/OffsetPage";
export { LinkedPage } from "@voltis/modules/Pagination/LinkedPage";
export { LinkedOffsetPage } from "@voltis/modules/Pagination/LinkedOffsetPage";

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
export { PaginationOptionError } from "@voltis/modules/Pagination/Errors/PaginationOptionError";

// Types — the branded cursor userland carries between pages (a plain
// string cannot pose as one), the fields a page is built from, the
// envelopes a page serialises to, the links a linked page carries and
// the options that shape them, and the shape `config/pagination.ts` is
// annotated with.
export type { Cursor } from "@voltis/modules/Pagination/Types/Cursor";
export type { PageFields } from "@voltis/modules/Pagination/Page";
export type { OffsetPageFields } from "@voltis/modules/Pagination/OffsetPage";
export type { PageMeta, PageEnvelope, LinkedPageEnvelope } from "@voltis/modules/Pagination/Types/PageEnvelope";
export type { OffsetPageMeta, OffsetPageEnvelope, LinkedOffsetPageEnvelope } from "@voltis/modules/Pagination/Types/OffsetPageEnvelope";
export type { KeysetPageLinks } from "@voltis/modules/Pagination/Links/Types/KeysetPageLinks";
export type { OffsetPageLinks } from "@voltis/modules/Pagination/Links/Types/OffsetPageLinks";
export type { PageLinkOptions } from "@voltis/modules/Pagination/Links/Types/PageLinkOptions";
export type { PaginationConfigShape } from "@voltis/modules/Pagination/Config/PaginationConfig";
export type { PaginationSettingsFields } from "@voltis/modules/Pagination/PaginationSettings";
