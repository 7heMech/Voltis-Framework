import { RequestValidation, v } from 'voltis/validation';
import type { InputMatchesRequest } from 'voltis/validation';
import type { UseSignInLinkInput } from '@modules/Users/Interface/Requests/UseSignInLinkInput';

/**
 * What the page a magic sign-in link opens sends when its button is
 * pressed: the token from the link's address. Whether the token still
 * works is the sign-in's own answer.
 */
export class UseSignInLinkRequest extends RequestValidation
{
    public override schema()
    {
        return v.schema({
            token: v.string().required(),
        });
    }
}

// UseSignInLinkInput, the type a page's form is written against, is checked here
// against the schema above: this line fails to compile when the two drift apart.
export type UseSignInLinkInputMatchesRequest = InputMatchesRequest<UseSignInLinkInput, UseSignInLinkRequest>;
