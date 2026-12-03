import { RequestValidation, v } from 'voltis/validation';

/**
 * What the page a user types the code for their new address into
 * sends. The code is read in any letter case, with or without its
 * hyphen or spaces, so only its presence and a generous length are
 * checked here.
 */
export class ConfirmEmailChangeRequest extends RequestValidation
{
    public override schema()
    {
        return v.schema({
            code: v.string().required().max(32),
        });
    }
}
