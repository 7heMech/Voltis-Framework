import { QueryBuildError } from "#voltis/modules/Database/Errors/QueryBuildError";
import { TimerDelayCeiling } from "#voltis/modules/Database/Internal/TimerDelayCeiling";

/**
 * Validates the builder's per-call numeric options against their honest
 * domains, refusing with `QueryBuildError` naming the option: `limit` and
 * `offset` are non-negative safe integers, a batch, chunk or page size
 * is a positive one, and a client-side timer window is additionally
 * bounded by what a timer can actually carry. The floor is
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

    public static requirePositiveSafeInteger(value: number, optionName: string): number
    {
        if (Number.isSafeInteger(value) === false || value <= 0)
        {
            throw new QueryBuildError(`${optionName} takes a positive safe integer — received ${String(value)}`);
        }

        return value;
    }

    /**
     * A client-side timer window: a positive safe integer no larger
     * than what a `setTimeout` delay can carry, or `null` for off. A
     * `0` is refused rather than read as a second spelling of off —
     * the same domain the config-level window is validated against.
     */
    public static requireTimerDelayOrNull(value: number | null, optionName: string): number | null
    {
        if (value === null)
        {
            return null;
        }

        QueryOptionValidator.requirePositiveSafeInteger(value, optionName);

        if (value > TimerDelayCeiling.MAXIMUM_DELAY_MS)
        {
            throw new QueryBuildError(
                `${optionName} takes at most ${TimerDelayCeiling.MAXIMUM_DELAY_MS} — the window is a JavaScript timer and a ` +
                `longer delay would fire at once (received ${String(value)})`
            );
        }

        return value;
    }

    /** A textual option that must say something — a non-empty string, or a refusal naming the option. */
    public static requireNonEmptyText(value: unknown, optionName: string): string
    {
        if (typeof value !== "string" || value.length === 0)
        {
            throw new QueryBuildError(`${optionName} takes a non-empty string — received ${typeof value === "string" ? "an empty string" : typeof value}`);
        }

        return value;
    }

    /** A condition is a boolean, never a truthy value: under truthiness `when(teamId, …)` with `teamId = 0` would silently skip, so a non-boolean is refused naming the verb and pointing at the presence forms. */
    public static requireBoolean(value: boolean, optionName: string): boolean
    {
        if (typeof value !== "boolean")
        {
            // `typeof null` is "object", so null is named as itself.
            const receivedKind = value === null ? "null" : typeof value;

            throw new QueryBuildError(`${optionName} takes a boolean — received ${receivedKind}; test a value's presence with whenPresent() / whenAbsent()`);
        }

        return value;
    }

    /** A per-call option drawn from a closed `as const` vocabulary — the member itself, or a refusal naming the option. */
    public static requireMemberOf<Vocabulary extends Record<string, string>>(
        vocabulary: Vocabulary,
        value: unknown,
        optionName: string
    ): Vocabulary[keyof Vocabulary]
    {
        const members = Object.values(vocabulary);

        if (typeof value !== "string" || members.includes(value) === false)
        {
            throw new QueryBuildError(`${optionName} takes one of ${members.map((member) => `'${member}'`).join(", ")} — received ${String(value)}`);
        }

        return value as Vocabulary[keyof Vocabulary];
    }

    /**
     * A cursor option's TYPE — a string is the only thing that can be
     * a cursor at all; whether it is a valid one is the codec's
     * question and answered as `InvalidCursorError`, never here.
     */
    public static requireCursorToken(value: unknown, optionName: string): string
    {
        if (typeof value !== "string")
        {
            throw new QueryBuildError(`${optionName} takes a cursor minted by paginate() — received ${typeof value}`);
        }

        return value;
    }
}
