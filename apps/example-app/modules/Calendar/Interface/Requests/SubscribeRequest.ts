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

    // A field a browser's form leaves empty arrives as an empty string,
    // which the app's ConvertEmptyStringsToNull input transform
    // (bootstrap/HttpKernel.ts) makes null. A required field that is null
    // fails the `null` rule, and one that is not sent at all fails
    // `required`, so a form's "please fill this in" message is given for
    // both.
    public override messages(): Record<string, string>
    {
        return {
            'name.required':  'Please tell us your name.',
            'name.null':      'Please tell us your name.',
            'email.required': 'Please give an email address.',
            'email.null':     'Please give an email address.',
            'email.email':    'That does not look like an email address.',
        };
    }
}
