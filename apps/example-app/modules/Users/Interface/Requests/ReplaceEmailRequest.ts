import { RequestValidation, v } from 'voltis/validation';
import type { InputMatchesRequest } from 'voltis/validation';
import type { ReplaceEmailInput } from '@modules/Users/Interface/Requests/ReplaceEmailInput';

/**
 * What the admin's "replace this user's email address" form sends: the
 * user, the new address, and one yes or no for each of the three
 * things Auth.changeEmail() can be told. Whether the address is free
 * the change itself answers, as a failed check of the email field.
 */
export class ReplaceEmailRequest extends RequestValidation
{
    public override schema()
    {
        return v.schema({
            userId:                v.number().required().integer().min(1),
            email:                 v.string().required().email().max(254),
            emailVerified:         v.boolean().required(),
            invalidateSessions:    v.boolean().required(),
            notifyPreviousAddress: v.boolean().required(),
        });
    }
}

// ReplaceEmailInput, the type a page's form is written against, is checked here
// against the schema above: this line fails to compile when the two drift apart.
export type ReplaceEmailInputMatchesRequest = InputMatchesRequest<ReplaceEmailInput, ReplaceEmailRequest>;
