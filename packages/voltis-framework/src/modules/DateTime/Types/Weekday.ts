/**
 * ISO 8601 weekday names. ISO numbering treats Monday as day 1 and
 * Sunday as day 7. Voltis exposes the string form rather than the
 * integer because it round-trips through JSON and config files
 * legibly, and because `dayOfWeek === 'monday'` reads as English
 * intent without forcing the reader to remember a numbering scheme.
 */
export const Weekday = {
    Monday: "monday",
    Tuesday: "tuesday",
    Wednesday: "wednesday",
    Thursday: "thursday",
    Friday: "friday",
    Saturday: "saturday",
    Sunday: "sunday",
} as const;

export type Weekday = (typeof Weekday)[keyof typeof Weekday];
