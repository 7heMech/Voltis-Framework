import { RequestValidation, v } from 'voltis/validation';
import type { InputMatchesRequest } from 'voltis/validation';
import type { ConfirmEmailChangeInput } from '@modules/Users/Interface/Requests/ConfirmEmailChangeInput';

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

// ConfirmEmailChangeInput, the type a page's form is written against, is checked here
// against the schema above: this line fails to compile when the two drift apart.
export type ConfirmEmailChangeInputMatchesRequest = InputMatchesRequest<ConfirmEmailChangeInput, ConfirmEmailChangeRequest>;
