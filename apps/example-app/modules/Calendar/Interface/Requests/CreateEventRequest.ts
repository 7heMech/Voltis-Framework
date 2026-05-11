import { RequestValidation, v } from 'voltis/validation';

export class CreateEventRequest extends RequestValidation
{
    public override schema()
    {
        return v.schema({
            title:    v.string().required().min(2).max(255),
            location: v.string().optional().max(255),
            status:   v.enum(['draft', 'published', 'cancelled'] as const).default('draft'),
            capacity: v.number().optional().integer().between(1, 1000),

            // `v.date()` parses ISO 8601 strings with at least day-level
            // precision — partial forms like "2024" or "2024-01" are
            // rejected so they can't silently coerce to January 1st at
            // midnight. The `.after(v.ref('startsAt'))` rule resolves
            // its bound from the validated root data at runtime.
            startsAt: v.date().required(),
            endsAt:   v.date().required().after(v.ref('startsAt')),

            // `.unique({ compare })` deduplicates via a custom pairwise
            // predicate. Here it makes tag uniqueness case-insensitive
            // without mutating the stored casing — `["Meeting", "meeting"]`
            // is rejected as a duplicate, but a unique `["Standup"]`
            // keeps its original capital `S`. The default `.unique()`
            // (no args) uses deep structural equality, which is the
            // right choice for arrays of JSON-shaped objects.
            tags: v.array(v.string().required().min(2).max(40))
                .optional()
                .max(10)
                .unique({
                    compare: function(left, right)
                    {
                        return left.toLowerCase() === right.toLowerCase();
                    },
                }),

            // `.unique(selector)` projects each item through the
            // selector and deduplicates on the projection. The
            // `prepare()` hook below normalises attendee emails to
            // lowercase before validation runs, so projecting through
            // `attendee.email` catches "same person, different casing"
            // submissions (e.g. `Bob@example.com` and `bob@example.com`).
            attendees: v.array({
                name:  v.string().required().min(2),
                email: v.string().required().email(),
            })
                .optional()
                .max(50)
                .unique(attendee => attendee.email),
        });
    }

    public override messages(): Record<string, string>
    {
        return {
            'title.required':           'Please provide a title for the event.',
            // Uses `:attribute` so the `attributes()` override below has
            // a visible effect in custom messages too — renders as
            // "The end date must come after the start date." rather than
            // the auto-humanised "ends at".
            'endsAt.after':             'The :attribute must come after the start date.',
            'tags.*.min':               'Each tag must be at least :min characters long.',
            'attendees.*.email.email':  'Each attendee needs a valid email address.',
        };
    }

    // Substituted into every `:attribute` placeholder — affects both the
    // built-in default messages (e.g. "The :attribute field is required.")
    // and any custom message in `messages()` that includes `:attribute`.
    // Without this map the framework auto-humanises the field path
    // ("startsAt" → "starts at"), which is rarely what you want.
    public override attributes(): Record<string, string>
    {
        return {
            startsAt: 'start date',
            endsAt:   'end date',
        };
    }

    /**
     * Massage the raw request body before validation runs. `prepare()`
     * is async so production hooks can `await` IO — decoding a JWT,
     * hitting a lookup table, calling a service from the DI container —
     * without fighting the type system. Pure synchronous transforms
     * also work: `async` wraps a plain return value in a `Promise`
     * automatically, so the only cost is an awaited microtask.
     *
     * The return value REPLACES the raw body; the schema sees only the
     * prepared form. Keep transforms defensive — the raw body could be
     * any JSON value — and prefer narrow type checks over assumptions.
     */
    public override async prepare(rawData: unknown): Promise<unknown>
    {
        const data = (rawData ?? {}) as Record<string, unknown>;

        return {
            ...data,
            title:    typeof data.title === 'string' ? data.title.trim() : data.title,
            location: typeof data.location === 'string' ? data.location.trim() : data.location,
            // Lowercase + trim attendee emails so the schema's
            // `.unique(attendee => attendee.email)` projection treats
            // varied-case duplicates as the same identity.
            attendees: Array.isArray(data.attendees)
                ? data.attendees.map(attendee =>
                {
                    if (attendee !== null && typeof attendee === 'object' && 'email' in attendee && typeof attendee.email === 'string')
                    {
                        return { ...attendee, email: attendee.email.trim().toLowerCase() };
                    }
                    return attendee;
                })
                : data.attendees,
        };
    }
}
