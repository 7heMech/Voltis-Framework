import { ValidationException } from "#voltis/modules/Validation/Exceptions/ValidationException";

/**
 * Thrown by `Auth.createUser()` when the address already belongs to a
 * user, a retired one included, and by a change of email address when
 * another account has the address it is to. Two calls racing for one
 * address cannot both succeed: the database refuses the second.
 *
 * It extends `ValidationException`, so it is answered exactly as a
 * failed check of the `email` field is: a `422` for a script, and a
 * redirect back to the form for a browser. Sign-up therefore says when
 * an address is taken, which the docs state as a risk an app accepts.
 */
export class EmailTakenException extends ValidationException
{
    public static override readonly displayName: string = "EmailTakenException";

    public static readonly MESSAGE: string = "This email address is already in use.";

    public constructor(options?: { cause?: unknown })
    {
        super({ email: [EmailTakenException.MESSAGE] }, EmailTakenException.MESSAGE, options);
        this.name = "EmailTakenException";
    }
}
