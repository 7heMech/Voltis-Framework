import { RequestValidation, v } from 'voltis/validation';
import type { InputMatchesRequest } from 'voltis/validation';
import type { StartImpersonationInput } from '@modules/Users/Interface/Requests/StartImpersonationInput';

/**
 * What an admin page sends to sign its admin in as another user: who,
 * and why. The reason is for the record: the framework puts it on its
 * event and in the log.
 */
export class StartImpersonationRequest extends RequestValidation
{
    public override schema()
    {
        return v.schema({
            userId: v.number().required().integer().min(1),
            reason: v.string().required().max(200),
        });
    }
}

// StartImpersonationInput, the type a page's form is written against, is checked here
// against the schema above: this line fails to compile when the two drift apart.
export type StartImpersonationInputMatchesRequest = InputMatchesRequest<StartImpersonationInput, StartImpersonationRequest>;
