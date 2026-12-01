import { RequestValidation, v } from 'voltis/validation';

/**
 * What the "email me a sign-in link" form sends: an address. Only its
 * shape is checked here. Whether a link was sent is never said: the
 * answer is the same for every address.
 */
export class SendSignInLinkRequest extends RequestValidation
{
    public override schema()
    {
        return v.schema({
            email: v.string().required().email().max(254),
        });
    }
}
