import { RequestValidation, v } from 'voltis/validation';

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
