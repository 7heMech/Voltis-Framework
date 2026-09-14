import { PaginationError } from "@voltis/modules/Pagination/Errors/PaginationError";

/**
 * Thrown when an option given at a call site is outside its domain — a
 * `links.path` that is not a same-origin path, a `links.query` key that
 * names a page parameter, a page number handed to `url()` that is not a
 * positive whole number. `optionName` is the option as the caller wrote
 * it (`links.fragment`, `page`, `start`).
 *
 * It is a programming error at the call site, never a client error: the
 * framework never hands client input to an option, so this is never
 * rendered as a 4xx.
 */
export class PaginationOptionError extends PaginationError
{
    public static override readonly displayName: string = "PaginationOptionError";

    public override readonly code = "pagination-option-invalid" as const;
    public readonly optionName: string;

    public constructor(optionName: string, problemDescription: string, options?: { cause?: unknown })
    {
        super(`Pagination option '${optionName}' is invalid: ${problemDescription}`, options);
        this.name = "PaginationOptionError";
        this.optionName = optionName;
    }
}
