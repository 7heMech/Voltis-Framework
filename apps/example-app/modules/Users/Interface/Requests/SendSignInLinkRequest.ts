import { RequestValidation, v } from 'voltis/validation';
import type { InputMatchesRequest } from 'voltis/validation';
import type { SendSignInLinkInput } from '@modules/Users/Interface/Requests/SendSignInLinkInput';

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

// SendSignInLinkInput, the type a page's form is written against, is checked here
// against the schema above: this line fails to compile when the two drift apart.
export type SendSignInLinkInputMatchesRequest = InputMatchesRequest<SendSignInLinkInput, SendSignInLinkRequest>;
