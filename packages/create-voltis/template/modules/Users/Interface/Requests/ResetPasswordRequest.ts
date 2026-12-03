import { RequestValidation, v } from 'voltis/validation';
import type { InputMatchesRequest } from 'voltis/validation';
import type { ResetPasswordInput } from '@modules/Users/Interface/Requests/ResetPasswordInput';

/**
 * What the page a reset link opens sends: the token from the link's
 * address, and the new password, under the same rule sign-up asks for,
 * typed twice so a mistyped one is refused here. Whether the token
 * still works is the reset's own answer.
 */
export class ResetPasswordRequest extends RequestValidation
{
    public override schema()
    {
        return v.schema({
            token:                v.string().required(),
            password:             v.password().required().min(12).numbers().symbols(),
            passwordConfirmation: v.string().required().equalTo(v.ref('password')),
        });
    }

    /** What the confirmation field says when it is left empty, or does not match the password. */
    public override messages(): Record<string, string>
    {
        return {
            'passwordConfirmation.required': 'Type your new password again.',
            'passwordConfirmation.equalTo':  'The two passwords do not match.',
        };
    }
}

// ResetPasswordInput, the type a page's form is written against, is checked here
// against the schema above: this line fails to compile when the two drift apart.
export type ResetPasswordInputMatchesRequest = InputMatchesRequest<ResetPasswordInput, ResetPasswordRequest>;
