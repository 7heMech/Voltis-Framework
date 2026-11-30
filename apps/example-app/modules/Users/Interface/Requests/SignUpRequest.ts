import { RequestValidation, v } from 'voltis/validation';
import type { InputMatchesRequest } from 'voltis/validation';
import type { SignUpInput } from '@modules/Users/Interface/Requests/SignUpInput';

/**
 * What the sign-up form sends. The password rule is this app's own
 * choice: the framework sets none. A password is never trimmed, so a
 * space at either end is part of it.
 */
export class SignUpRequest extends RequestValidation
{
    public override schema()
    {
        return v.schema({
            email:     v.string().required().email().max(254),
            password:  v.password().required().min(12).numbers().symbols(),
            firstName: v.string().required().min(1).max(80),
            lastName:  v.string().required().min(1).max(80),
        });
    }
}

// SignUpInput, the type a page's form is written against, is checked here
// against the schema above: this line fails to compile, naming the fields,
// when the two drift apart.
export type SignUpInputMatchesRequest = InputMatchesRequest<SignUpInput, SignUpRequest>;
