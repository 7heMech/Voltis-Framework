import type { CursorProtection } from "@voltis/modules/Pagination/Enums/CursorProtection";
import type { PaginationConfigShape } from "@voltis/modules/Pagination/Config/PaginationConfig";

/** The values a `PaginationSettings` is built from — a validated `pagination.*` tree, key for key. */
export type PaginationSettingsFields = {
    readonly cursor: CursorProtection;
    readonly defaultSize: number;
    readonly maxSize: number;
    readonly maxLinkWindow: number;
};

/**
 * The `config/pagination.ts` values as one immutable value: the
 * protection keyset cursors are minted with by default, the page-size
 * default and ceiling for paged requests, and the widest window of
 * page links `urlRange()` builds in one call.
 *
 * A class rather than a type alias so it can serve as a constructor
 * token — reference-first wiring for framework registration and
 * constructor injection. Domain validation lives once, in
 * `PaginationConfigValidator`; this class trusts the tree it is built
 * from and never re-judges it.
 */
export class PaginationSettings
{
    public static readonly displayName: string = "PaginationSettings";

    public readonly cursor: CursorProtection;
    public readonly defaultSize: number;
    public readonly maxSize: number;
    public readonly maxLinkWindow: number;

    public constructor(fields: PaginationSettingsFields)
    {
        this.cursor = fields.cursor;
        this.defaultSize = fields.defaultSize;
        this.maxSize = fields.maxSize;
        this.maxLinkWindow = fields.maxLinkWindow;
    }

    /** The settings a `pagination.*` tree declares — construct only from a tree `PaginationConfigValidator` accepted. */
    public static fromConfig(paginationConfig: PaginationConfigShape): PaginationSettings
    {
        return new PaginationSettings({
            cursor: paginationConfig.cursor,
            defaultSize: paginationConfig.defaultSize,
            maxSize: paginationConfig.maxSize,
            maxLinkWindow: paginationConfig.maxLinkWindow,
        });
    }
}
