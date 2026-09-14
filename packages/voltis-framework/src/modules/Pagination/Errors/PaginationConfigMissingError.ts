import { PaginationError } from "@voltis/modules/Pagination/Errors/PaginationError";

/**
 * Thrown eagerly by `PaginationFrameworkModule.register` when a
 * required `pagination.*` key is absent from the merged config tree at
 * boot — an absent `config/pagination.ts`, or a key removed from it.
 *
 * No framework-side fallback is registered for these keys, deliberately:
 * a stand-in page size or cursor protection would let an app boot on
 * values the developer never chose, and every paged request would then
 * be sized or refused by a ceiling nobody configured. Failing loud at
 * boot, naming the key and the file to restore, keeps the contract
 * honest. `PaginationConfigInvalidError` is its sibling for a key that
 * is present with a value outside its domain.
 */
export class PaginationConfigMissingError extends PaginationError
{
    public static override readonly displayName: string = "PaginationConfigMissingError";

    public override readonly code = "pagination-config-missing" as const;
    public readonly missingKey: string;

    public constructor(missingKey: string, options?: { cause?: unknown })
    {
        super(
            `Required Pagination config key '${missingKey}' is not set. ` +
            `The Pagination module needs a 'config/pagination.ts' file in your app, ` +
            `exporting the cursor protection and the page-size default and ceiling. ` +
            `Copy the template at 'packages/create-voltis/template/config/pagination.ts' ` +
            `into your app's 'config/' directory and reboot.`,
            options
        );
        this.name = "PaginationConfigMissingError";
        this.missingKey = missingKey;
    }
}
