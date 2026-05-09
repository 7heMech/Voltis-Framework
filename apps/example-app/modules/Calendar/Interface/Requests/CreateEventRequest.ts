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
            startsAt: v.date().required(),
            endsAt:   v.date().required().after(v.ref('startsAt')),
            tags:     v.array(v.string().required().min(2).max(40)).optional().max(10).unique(),

            // Demonstrates the v.array({...}) object-shorthand for arrays
            // of objects — auto-wraps the shape in v.schema() under the
            // hood. Errors land at indexed paths like attendees.0.email.
            attendees: v.array({
                name:  v.string().required().min(2),
                email: v.string().required().email(),
            }).optional().max(50),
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
}
