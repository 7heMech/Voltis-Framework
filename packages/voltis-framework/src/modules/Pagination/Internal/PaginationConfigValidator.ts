import { CursorProtection } from "#voltis/modules/Pagination/Enums/CursorProtection";
import { PaginationConfigInvalidError } from "#voltis/modules/Pagination/Errors/PaginationConfigInvalidError";
import type { PaginationConfigShape } from "#voltis/modules/Pagination/Config/PaginationConfig";

/**
 * Validation of a `pagination.*` tree: every value bounded to the
 * domain its consumers can carry, so a bad setting is refused naming
 * its key path rather than surfacing later as a refused request, a
 * page size nobody chose or a link window that refuses every range.
 * It judges the values a tree holds; whether a key is present at all
 * is the caller's question.
 */
export class PaginationConfigValidator
{
    public static validate(paginationConfig: PaginationConfigShape): void
    {
        PaginationConfigValidator.requirePlainObjectBlock(paginationConfig, "pagination");
        PaginationConfigValidator.validateCursorProtection(paginationConfig.cursor);
        PaginationConfigValidator.requirePositiveSafeInteger(paginationConfig.defaultSize, "pagination.defaultSize");
        PaginationConfigValidator.requirePositiveSafeInteger(paginationConfig.maxSize, "pagination.maxSize");

        if (paginationConfig.defaultSize > paginationConfig.maxSize)
        {
            throw new PaginationConfigInvalidError(
                "pagination.defaultSize",
                `received ${paginationConfig.defaultSize}, which exceeds pagination.maxSize (${paginationConfig.maxSize}) — ` +
                "a request naming no size would be refused by the ceiling meant for oversized requests."
            );
        }

        PaginationConfigValidator.requirePositiveSafeInteger(paginationConfig.maxLinkWindow, "pagination.maxLinkWindow");
    }

    private static validateCursorProtection(value: unknown): void
    {
        const protections: readonly string[] = Object.values(CursorProtection);

        if (typeof value !== "string" || protections.includes(value) === false)
        {
            throw new PaginationConfigInvalidError(
                "pagination.cursor",
                `received ${PaginationConfigValidator.describeValue(value)} — use "encrypted", "signed" or "plain".`
            );
        }
    }

    /**
     * A page size is a count of rows and a link window a count of
     * pages: `Number.isSafeInteger` is the floor (an integer past 2^53
     * has already lost precision and would reach a `limit` bind as
     * exponential notation), and zero or a negative count is no page,
     * and no window, at all.
     */
    private static requirePositiveSafeInteger(value: unknown, keyPath: string): void
    {
        if (typeof value !== "number" || Number.isSafeInteger(value) === false || value <= 0)
        {
            throw new PaginationConfigInvalidError(
                keyPath,
                `received ${PaginationConfigValidator.describeValue(value)} — use a positive whole number.`
            );
        }
    }

    /**
     * The config loader hands the tree back as whatever the file
     * exported; a `null`, an array or a scalar in place of the block
     * would otherwise surface as a bare TypeError on the first key read
     * rather than a config error naming the block.
     */
    private static requirePlainObjectBlock(blockValue: unknown, keyPath: string): void
    {
        if (typeof blockValue !== "object" || blockValue === null || Array.isArray(blockValue))
        {
            throw new PaginationConfigInvalidError(keyPath, "it must be a plain object.");
        }
    }

    private static describeValue(value: unknown): string
    {
        if (typeof value === "string")
        {
            return `'${value}'`;
        }

        return String(value);
    }
}
