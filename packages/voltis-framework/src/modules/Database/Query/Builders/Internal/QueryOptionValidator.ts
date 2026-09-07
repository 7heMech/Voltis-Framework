import { QueryBuildError } from "@voltis/modules/Database/Errors/QueryBuildError";

/**
 * Validates the builder's per-call numeric options against their honest
 * domains, refusing with `QueryBuildError` naming the option: `limit` and
 * `offset` are non-negative safe integers. The floor is
 * `Number.isSafeInteger`, never bare `isInteger` — a value past 2^53
 * has already lost integer precision, and past 1e21 it would reach the
 * wire in exponential notation.
 */
export class QueryOptionValidator
{
    public static requireNonNegativeSafeInteger(value: number, optionName: string): number
    {
        if (Number.isSafeInteger(value) === false || value < 0)
        {
            throw new QueryBuildError(`${optionName} takes a non-negative safe integer — received ${String(value)}`);
        }

        return value;
    }

    // TODO: no call sites yet — the positive-integer options (batch size, chunk
    // size, page size, page number) arrive with the chunking and pagination rungs.
    public static requirePositiveSafeInteger(value: number, optionName: string): number
    {
        if (Number.isSafeInteger(value) === false || value <= 0)
        {
            throw new QueryBuildError(`${optionName} takes a positive safe integer — received ${String(value)}`);
        }

        return value;
    }
}
