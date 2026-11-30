import { Instant } from "@voltis/modules/DateTime/Instant";
import { PromiseSettlement } from "@voltis/modules/Utilities/PromiseSettlement/PromiseSettlement";

/**
 * The mechanical edges the auth settings share: what a timer can arm,
 * the latest time that can be stored, and how a length of time is read
 * out of a config file.
 */
export class AuthValueDomain
{
    public static readonly displayName: string = "AuthValueDomain";

    /** Past this, `setTimeout` fires at once. */
    public static readonly MAXIMUM_TIMER_WINDOW_MS: number = PromiseSettlement.MAX_WINDOW_MS;

    /** The furthest from 1970 an `Instant` reaches, in milliseconds. */
    public static readonly MAXIMUM_EPOCH_MS: number = Instant.LATEST.toEpochMilliseconds();

    /**
     * A `Duration`'s length in whole milliseconds, or `null` when `value` is
     * not a duration, or has no fixed length because it holds months or
     * years. Read without `instanceof`, because a `config/*.ts` file can hold
     * a duration from another bundle copy.
     */
    public static fixedMillisecondsOf(value: unknown): number | null
    {
        if (typeof value !== "object" || value === null)
        {
            return null;
        }

        const hasCalendarUnits: unknown = Reflect.get(value, "hasCalendarUnits");
        const toMilliseconds: unknown = Reflect.get(value, "toMilliseconds");

        if (typeof hasCalendarUnits !== "function" || typeof toMilliseconds !== "function")
        {
            return null;
        }

        if (hasCalendarUnits.call(value) === true)
        {
            return null;
        }

        const milliseconds: unknown = toMilliseconds.call(value);

        return typeof milliseconds === "number" && Number.isSafeInteger(milliseconds) ? milliseconds : null;
    }
}
