import { RequestValidation, v } from 'voltis/validation';

/**
 * What the page a magic sign-in link opens sends when its button is
 * pressed: the token from the link's address. Whether the token still
 * works is the sign-in's own answer.
 */
export class UseSignInLinkRequest extends RequestValidation
{
    public override schema()
    {
        return v.schema({
            token: v.string().required(),
        });
    }
}
