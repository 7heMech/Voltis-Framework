import type { PaginationConfigShape } from "#voltis/modules/Pagination/Config/PaginationConfig";
import { CursorProtection } from "#voltis/modules/Pagination/Enums/CursorProtection";

/**
 * Canonical `pagination.*` config payload for framework test fixtures.
 *
 * `PaginationFrameworkModule.register()` requires `pagination.cursor`,
 * `pagination.defaultSize`, `pagination.maxSize` and
 * `pagination.maxLinkWindow` to be present in the global config tree —
 * any fixture that drives `Application.boot()` end-to-end must
 * therefore ship a `config/pagination.ts` file. Most fixtures page
 * nothing at all; they just need the keys present so the boot check
 * passes.
 *
 * Re-export this from each fixture's `config/pagination.ts`:
 *
 * ```ts
 * export { paginationConfig } from "#voltis/modules/Testing/Internal/Pagination/PaginationFixtureDefaults";
 * ```
 *
 * Mirrors the canonical defaults shipped to userland by
 * `packages/create-voltis/template/config/pagination.ts`. A fixture
 * that genuinely needs to vary pagination config writes its own
 * `config/pagination.ts` instead of importing this one.
 */
export const paginationConfig: PaginationConfigShape = {
    cursor: CursorProtection.Encrypted,
    defaultSize: 20,
    maxSize: 100,
    maxLinkWindow: 100,
};
