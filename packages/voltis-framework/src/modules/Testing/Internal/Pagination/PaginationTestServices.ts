import { CursorProtection } from "@voltis/modules/Pagination/Enums/CursorProtection";
import { PaginationSettings } from "@voltis/modules/Pagination/PaginationSettings";
import type { PaginationSettingsFields } from "@voltis/modules/Pagination/PaginationSettings";
import { PaginationRequestReader } from "@voltis/modules/Pagination/Request/PaginationRequestReader";

/**
 * The settings a suite hands to a `DatabaseManager` or to a builder's
 * services: `Plain` cursors — the builder suites read the tokens they
 * mint, and a protected token needs an Encryption manager on the
 * container — with the shipped page-size default and ceiling and the
 * shipped link-window ceiling. Override only what a case exercises.
 */
export function makePaginationSettings(overrides: Partial<PaginationSettingsFields> = {}): PaginationSettings
{
    return new PaginationSettings({
        cursor: CursorProtection.Plain,
        defaultSize: 20,
        maxSize: 100,
        maxLinkWindow: 100,
        ...overrides,
    });
}

/** A reader over {@link makePaginationSettings} — the same defaults, the same overrides. */
export function makePaginationRequestReader(overrides: Partial<PaginationSettingsFields> = {}): PaginationRequestReader
{
    return new PaginationRequestReader(makePaginationSettings(overrides));
}
