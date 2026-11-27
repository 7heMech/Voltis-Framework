import { RequestValidation, v } from 'voltis/validation';

/** What the mail demo's form sends: the address the demo mail goes to. */
export class SendDemoMailRequest extends RequestValidation
{
    public override schema()
    {
        return v.schema({
            to: v.string().required().email().max(254),
        });
    }

    public override messages(): Record<string, string>
    {
        return {
            'to.required': 'Please give the address to send the mail to.',
            'to.email':    'That does not look like an email address.',
        };
    }
}
