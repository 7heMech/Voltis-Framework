import { RequestValidation, v } from 'voltis/validation';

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
