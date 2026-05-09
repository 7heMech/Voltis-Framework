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
        });
    }

    public override messages(): Record<string, string>
    {
        return {
            'title.required':    'Please provide a title for the event.',
            'endsAt.after':      'The event must end after it begins.',
            'tags.*.min':        'Each tag must be at least :min characters long.',
        };
    }
        };
    }
}
