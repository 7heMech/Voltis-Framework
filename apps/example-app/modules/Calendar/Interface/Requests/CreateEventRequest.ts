import { RequestValidation, v } from 'voltis/validation';

export class CreateEventRequest extends RequestValidation
{
    public override schema()
    {
        return v.schema({
            title:    v.string().required().min(2).max(255),
            location: v.string().optional().max(255),
        });
    }

    public override messages(): Record<string, string>
    {
        return {
            'title.required': 'Please provide a title for the event.',
        };
    }
}
