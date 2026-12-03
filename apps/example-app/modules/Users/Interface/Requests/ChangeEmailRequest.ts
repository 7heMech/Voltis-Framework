import { RequestValidation, v } from 'voltis/validation';

/**
 * What the "change my email address" form sends: the new address and
 * the current password. The address's shape is checked here. Whether
 * the password is right, and whether the address is free, the change
 * itself answers, each as a failed check of its field.
 */
export class ChangeEmailRequest extends RequestValidation
{
    public override schema()
    {
        return v.schema({
            email:           v.string().required().email().max(254),
            currentPassword: v.string().required(),
        });
    }
}
