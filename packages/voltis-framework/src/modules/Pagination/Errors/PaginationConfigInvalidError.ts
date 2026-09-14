import { PaginationError } from "@voltis/modules/Pagination/Errors/PaginationError";

/**
 * Thrown by `PaginationConfigValidator` when a `pagination.*` value is
 * PRESENT but outside its domain — an unknown cursor protection, a
 * page size that is not a positive whole number, a default size above
 * the ceiling. It covers presence with the wrong value only, so it
 * never lies about what actually went wrong; `PaginationConfigMissingError`
 * is its sibling for a key that is absent altogether.
 *
 * Refusing the value where the tree is judged — with the offending key
 * path in the message — beats the same mistake surfacing on the first
 * paged request as a refusal nobody configured.
 */
export class PaginationConfigInvalidError extends PaginationError
{
    public static override readonly displayName: string = "PaginationConfigInvalidError";

    public override readonly code = "pagination-config-invalid" as const;
    public readonly configKeyPath: string;

    public constructor(configKeyPath: string, problemDescription: string, options?: { cause?: unknown })
    {
        super(
            `Pagination config value '${configKeyPath}' is invalid: ${problemDescription} ` +
            `Fix it in your app's 'config/pagination.ts' and reboot.`,
            options
        );
        this.name = "PaginationConfigInvalidError";
        this.configKeyPath = configKeyPath;
    }
}
