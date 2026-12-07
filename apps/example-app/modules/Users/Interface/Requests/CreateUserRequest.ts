import { RequestValidation, v } from 'voltis/validation';
import type { InputMatchesRequest } from 'voltis/validation';
import type { CreateUserInput } from '@modules/Users/Interface/Requests/CreateUserInput';

/**
 * What the admin's "create a user" form sends: an address and the two
 * names. It asks for no password: the person is mailed a link, and
 * chooses their own.
 */
export class CreateUserRequest extends RequestValidation
{
    public override schema()
    {
        return v.schema({
            email:     v.string().required().email().max(254),
            firstName: v.string().required().min(1).max(80),
            lastName:  v.string().required().min(1).max(80),
        });
    }
}

// CreateUserInput, the type a page's form is written against, is checked here
// against the schema above: this line fails to compile when the two drift apart.
export type CreateUserInputMatchesRequest = InputMatchesRequest<CreateUserInput, CreateUserRequest>;
