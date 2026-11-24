/**
 * What a request to create an event sends: the fields CreateEventRequest
 * validates, as they travel in JSON. A date is text there, an ISO 8601
 * instant with its offset, such as 2026-06-01T09:00:00+01:00.
 *
 * The calendar's Vue page builds a value of this type, and
 * CreateEventRequest.ts checks at compile time that its fields are the
 * fields the request's schema validates.
 *
 * The browser's code imports this file, so it is part of the browser's
 * code and imports nothing the server runs on. The front-end type-check
 * (`bun run typecheck:resources`) refuses an import of voltis/* here.
 */
export type CreateEventInput = {
    readonly title: string;
    readonly location?: string;
    readonly status?: 'draft' | 'published' | 'cancelled';
    readonly capacity?: number;
    readonly startsAt: string;
    readonly endsAt: string;
    readonly tags?: readonly string[];
    readonly attendees?: readonly {
        readonly name: string;
        readonly email: string;
    }[];
};
