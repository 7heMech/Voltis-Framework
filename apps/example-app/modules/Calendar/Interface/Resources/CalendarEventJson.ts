/**
 * The calendar's JSON, as its routes send it and its pages read it:
 * one event, the list GET /data/calendar/events answers with, and the
 * answer to a created event. CalendarEventResource and the controller
 * build values of these types and the Vue pages read them, so the two
 * sides cannot drift apart.
 *
 * The browser's code imports this file, so it is part of the browser's
 * code and imports nothing the server runs on. The front-end type-check
 * (`bun run typecheck:resources`) refuses an import of voltis/* here.
 */
export type CalendarEventJson = {
    readonly id: string;
    readonly title: string;
    readonly date: string;
};

export type CalendarEventListJson = {
    readonly route: string;
    readonly message: string;
    readonly data: readonly CalendarEventJson[];
    readonly maxEventsPerPage: number;
};

export type CreatedCalendarEventJson = {
    readonly route: string;
    readonly id: string;
};
