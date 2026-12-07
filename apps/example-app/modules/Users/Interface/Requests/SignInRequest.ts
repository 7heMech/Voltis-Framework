import { RequestValidation, v } from 'voltis/validation';
import type { InputMatchesRequest } from 'voltis/validation';
import type { SignInInput } from '@modules/Users/Interface/Requests/SignInInput';

/**
 * What the sign-in form sends. Only that both fields are there is
 * checked: whether the address has an account, and whether the password
 * is right, is one answer, which the sign-in itself gives.
 */
export class SignInRequest extends RequestValidation
{
    public override schema()
    {
        return v.schema({
            email:    v.string().required(),
            password: v.string().required(),
        });
    }
}

// Checked against the schema above, as SignUpInput is against its own.
export type SignInInputMatchesRequest = InputMatchesRequest<SignInInput, SignInRequest>;
