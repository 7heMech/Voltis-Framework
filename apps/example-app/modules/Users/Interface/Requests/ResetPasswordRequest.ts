import { RequestValidation, v } from 'voltis/validation';

/**
 * What the page a reset link opens sends: the token from the link's
 * address, and the new password, under the same rule sign-up asks for.
 * Whether the token still works is the reset's own answer.
 */
export class ResetPasswordRequest extends RequestValidation
{
    public override schema()
    {
        return v.schema({
            token:    v.string().required(),
            password: v.password().required().min(12).numbers().symbols(),
        });
    }
}
