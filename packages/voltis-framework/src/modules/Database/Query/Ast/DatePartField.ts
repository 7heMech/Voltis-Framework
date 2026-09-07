/** The fields an `extract` node may name. */
export const DatePartField = {
    Year: "year",
    Month: "month",
    Day: "day",
    Hour: "hour",
    Minute: "minute",
    Second: "second",
    DayOfWeek: "dow",
    DayOfYear: "doy",
    Week: "week",
    Quarter: "quarter",
    Epoch: "epoch",
} as const;

export type DatePartField = typeof DatePartField[keyof typeof DatePartField];
