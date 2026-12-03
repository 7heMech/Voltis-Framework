import { RequestValidation, v } from 'voltis/validation';
import type { InputMatchesRequest } from 'voltis/validation';
import type { VerifyEmailInput } from '@modules/Users/Interface/Requests/VerifyEmailInput';

/**
 * What the page a user types their verification code into sends. The
 * code is read in any letter case, with or without its hyphen or
 * spaces, so only its presence and a generous length are checked here.
 */
export class VerifyEmailRequest extends RequestValidation
{
    public override schema()
    {
        return v.schema({
            code: v.string().required().max(32),
        });
    }
}

// VerifyEmailInput, the type a page's form is written against, is checked here
// against the schema above: this line fails to compile when the two drift apart.
export type VerifyEmailInputMatchesRequest = InputMatchesRequest<VerifyEmailInput, VerifyEmailRequest>;
