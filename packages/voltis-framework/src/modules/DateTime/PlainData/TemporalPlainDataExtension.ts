import { Instant } from "#voltis/modules/DateTime/Instant";
import { LocalDate } from "#voltis/modules/DateTime/LocalDate";
import { LocalDateTime } from "#voltis/modules/DateTime/LocalDateTime";
import { LocalTime } from "#voltis/modules/DateTime/LocalTime";
import { IsoPrecision } from "#voltis/modules/DateTime/Types/IsoPrecision";
import type { PlainDataClaim } from "#voltis/modules/Utilities/PlainDataCodec/Types/PlainDataClaim";
import type { PlainDataExtension } from "#voltis/modules/Utilities/PlainDataCodec/Types/PlainDataExtension";
import type { PlainDataRestoration } from "#voltis/modules/Utilities/PlainDataCodec/Types/PlainDataRestoration";

/**
 * How the temporal values travel through `PlainDataCodec`: an
 * `Instant`, a `LocalDateTime`, a `LocalDate` and a `LocalTime` are
 * carried as tagged ISO text and rebuilt on the way back.
 *
 * The precision is stated on every value that has one, because
 * `toJSON()` follows the `datetime.iso.precision` setting: it would
 * throw before the config exists, and its output would change with the
 * setting.
 */
export class TemporalPlainDataExtension implements PlainDataExtension
{
    public static readonly displayName: string = "TemporalPlainDataExtension";

    private static readonly INSTANT_TAG: string = "instant";

    private static readonly LOCAL_DATE_TIME_TAG: string = "local-date-time";

    private static readonly LOCAL_DATE_TAG: string = "local-date";

    private static readonly LOCAL_TIME_TAG: string = "local-time";

    public claim(value: object): PlainDataClaim
    {
        if (value instanceof Instant)
        {
            return {
                outcome: "tagged",
                tag: TemporalPlainDataExtension.INSTANT_TAG,
                text: value.toIso({ precision: IsoPrecision.Milliseconds }),
            };
        }

        if (value instanceof LocalDateTime)
        {
            return {
                outcome: "tagged",
                tag: TemporalPlainDataExtension.LOCAL_DATE_TIME_TAG,
                text: value.toIso({ precision: IsoPrecision.Milliseconds }),
            };
        }

        if (value instanceof LocalDate)
        {
            return { outcome: "tagged", tag: TemporalPlainDataExtension.LOCAL_DATE_TAG, text: value.toIso() };
        }

        if (value instanceof LocalTime)
        {
            return {
                outcome: "tagged",
                tag: TemporalPlainDataExtension.LOCAL_TIME_TAG,
                text: value.toIso({ precision: IsoPrecision.Milliseconds }),
            };
        }

        return { outcome: "unclaimed" };
    }

    public restore(tag: string, text: string): PlainDataRestoration
    {
        switch (tag)
        {
            case TemporalPlainDataExtension.INSTANT_TAG:
                return { outcome: "restored", value: Instant.fromIso(text) };
            case TemporalPlainDataExtension.LOCAL_DATE_TIME_TAG:
                return { outcome: "restored", value: LocalDateTime.parse(text) };
            case TemporalPlainDataExtension.LOCAL_DATE_TAG:
                return { outcome: "restored", value: LocalDate.parse(text) };
            case TemporalPlainDataExtension.LOCAL_TIME_TAG:
                return { outcome: "restored", value: LocalTime.parse(text) };
        }

        return { outcome: "unknown-tag" };
    }
}
