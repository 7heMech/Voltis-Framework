import { RequestValidation, v } from 'voltis/validation';
import type { InputMatchesRequest } from 'voltis/validation';
import type { SignUpInput } from '@modules/Users/Interface/Requests/SignUpInput';

/**
 * What the sign-up form sends. The password rule is this app's own
 * choice: the framework sets none. A password is never trimmed, so a
 * space at either end is part of it.
 *
 * The password is typed twice, so a mistyped one is refused here,
 * before it becomes the account's password. Only the password itself
 * is handed on: the controller passes the framework named fields, and
 * the confirmation is not one of them.
 */
export class SignUpRequest extends RequestValidation
{
    public override schema()
    {
        return v.schema({
            email:                v.string().required().email().max(254),
            password:             v.password().required().min(12).numbers().symbols(),
            passwordConfirmation: v.string().required().equalTo(v.ref('password')),
            firstName:            v.string().required().min(1).max(80),
            lastName:             v.string().required().min(1).max(80),
        });
    }

    /** What the confirmation field says when it is left empty, or does not match the password. */
    public override messages(): Record<string, string>
    {
        return {
            'passwordConfirmation.required': 'Type your password again.',
            'passwordConfirmation.equalTo':  'The two passwords do not match.',
        };
    }
}

// SignUpInput, the type a page's form is written against, is checked here
// against the schema above: this line fails to compile, naming the fields,
// when the two drift apart.
export type SignUpInputMatchesRequest = InputMatchesRequest<SignUpInput, SignUpRequest>;
