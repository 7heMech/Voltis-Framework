import type { DisambiguationPolicy } from "#voltis/modules/DateTime/Types/DisambiguationPolicy";

/**
 * Per-call options accepted by every `ZonedDateTime` constructor that
 * takes a wall-clock local time and an IANA zone (`ZonedDateTime.of(...)`,
 * `LocalDateTime.atZone(...)`, `LocalDate.atZone(...)`, etc.).
 *
 * When the supplied local time is ambiguous (overlap) or skipped (gap),
 * the framework resolves it according to `disambiguation`. Omitting the
 * option uses the `'compatible'` default — earlier offset on overlap,
 * later valid time on gap.
 */
export type ZonedDateTimeOptions = {
    readonly disambiguation?: DisambiguationPolicy;
};
