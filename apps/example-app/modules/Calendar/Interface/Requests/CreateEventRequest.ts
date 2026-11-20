import { RequestValidation, v } from 'voltis/validation';
import type { InputMatchesRequest } from 'voltis/validation';
import type { CreateEventInput } from '@modules/Calendar/Interface/Requests/CreateEventInput';

export class CreateEventRequest extends RequestValidation
{
    public override schema()
    {
        return v.schema({
            title:    v.string().required().min(2).max(255),
            location: v.string().optional().max(255),
            status:   v.enum(['draft', 'published', 'cancelled'] as const).default('draft'),
            capacity: v.number().optional().integer().between(1, 1000),

            // `v.instant()` accepts strict ISO 8601 instants with an
            // explicit offset — `'2024-05-09T12:00:00Z'` or
            // `'2024-05-09T12:00:00+01:00'` — and coerces the input
            // into a Voltis `Instant`, a point on the global UTC
            // timeline. Forcing the offset means events are stored
            // unambiguously, never silently anchored to the server's
            // local zone. The `.after(v.ref('startsAt'))` rule resolves
            // its bound from the validated root data at runtime, with
            // the comparison happening on the underlying instant.
            startsAt: v.instant().required(),
            endsAt:   v.instant().required().after(v.ref('startsAt')),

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
            // The calendar's Vue form sends an empty field as an empty
            // string, which the app's ConvertEmptyStringsToNull input
            // transform makes null. A required field that is null fails the
            // `null` rule, not `required`, so each gets its message here too.
            'title.null':               'Please provide a title for the event.',
            'startsAt.null':            'Please choose when the event starts.',
            'endsAt.null':              'Please choose when the event ends.',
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
     * without fighting the type system.
     *
     * `this.normalise(rawData)` returns a fluent builder for the common
     * shape-changing operations (trim, lowercase, default, rename,
     * etc.) with built-in wildcard support. The chain here trims the
     * top-level strings and lowercases every attendee email so the
     * schema's `.unique(attendee => attendee.email)` projection treats
     * varied-case duplicates as the same identity. The builder is
     * thenable, so returning it directly from this async method
     * resolves to the prepared payload.
     *
     * The hand-written approach (returning a manually-built object
     * from `prepare()`) is still fully supported — `normalise()` is a
     * convenience for the chains that fit its grammar, not a
     * replacement.
     */
    public override async prepare(rawData: unknown): Promise<unknown>
    {
        return this.normalise(rawData)
            .trim('title', 'location', 'attendees.*.email')
            .toLowerCase('attendees.*.email');
    }
}

// CreateEventInput, the type the calendar's Vue form is written against, is
// checked here against the schema above: this line fails to compile, naming
// the fields, when the two drift apart.
export type CreateEventInputMatchesRequest = InputMatchesRequest<CreateEventInput, CreateEventRequest>;
