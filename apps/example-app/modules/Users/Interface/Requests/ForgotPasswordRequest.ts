import { RequestValidation, v } from 'voltis/validation';
import type { InputMatchesRequest } from 'voltis/validation';
import type { ForgotPasswordInput } from '@modules/Users/Interface/Requests/ForgotPasswordInput';

/**
 * What the "forgot my password" form sends: an address. Only its shape
 * is checked here. Whether it has an account is never said: the answer
 * is the same for every address.
 */
export class ForgotPasswordRequest extends RequestValidation
{
    public override schema()
    {
        return v.schema({
            email: v.string().required().email().max(254),
        });
    }
}

// ForgotPasswordInput, the type a page's form is written against, is checked here
// against the schema above: this line fails to compile when the two drift apart.
export type ForgotPasswordInputMatchesRequest = InputMatchesRequest<ForgotPasswordInput, ForgotPasswordRequest>;
