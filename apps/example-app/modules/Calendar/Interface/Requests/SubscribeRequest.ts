import { RequestValidation, v } from 'voltis/validation';

/** What the subscribe form sends: a name and an email address. */
export class SubscribeRequest extends RequestValidation
{
    public override schema()
    {
        return v.schema({
            name:  v.string().required().min(2).max(80),
            email: v.string().required().email().max(255),
        });
    }

    // A `required` message words a field that is missing and one the
    // form sends empty alike: an empty field arrives as null, through the
    // app's ConvertEmptyStringsToNull input transform.
    public override messages(): Record<string, string>
    {
        return {
            'name.required':  'Please tell us your name.',
            'email.required': 'Please give an email address.',
            'email.email':    'That does not look like an email address.',
        };
    }
}
