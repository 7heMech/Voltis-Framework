import { RequestValidation, v } from 'voltis/validation';
import type { InputMatchesRequest } from 'voltis/validation';
import type { ChangePasswordInput } from '@modules/Users/Interface/Requests/ChangePasswordInput';

/**
 * What the profile page's "change my password" form sends: the current
 * password and the new one, under the same rule sign-up asks for,
 * typed twice so a mistyped one is refused here. Whether the current
 * password is right the change itself answers, as a failed check of
 * that field.
 */
export class ChangePasswordRequest extends RequestValidation
{
    public override schema()
    {
        return v.schema({
            currentPassword:      v.string().required(),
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

// ChangePasswordInput, the type a page's form is written against, is checked here
// against the schema above: this line fails to compile when the two drift apart.
export type ChangePasswordInputMatchesRequest = InputMatchesRequest<ChangePasswordInput, ChangePasswordRequest>;
