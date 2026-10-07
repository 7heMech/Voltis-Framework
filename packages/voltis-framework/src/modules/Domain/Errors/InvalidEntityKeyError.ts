import { DomainModelError } from "@voltis/modules/Domain/Errors/DomainModelError";

/**
 * Thrown by `Identity.of()` when a numeric id is not a safe integer.
 * A numeric id is a whole number: a fraction, `NaN` or `Infinity`
 * identifies nothing (`NaN` is not even equal to itself), and past
 * 2^53 two different ids can collapse into one number.
 */
export class InvalidEntityKeyError extends DomainModelError
{
    public static override readonly displayName: string = "InvalidEntityKeyError";

    public override readonly code = "domain-invalid-entity-key" as const;

    public constructor()
    {
        super(
            "Identity.of() was given a numeric id that is not a safe integer. A numeric id must be a whole " +
            "number between -(2^53 - 1) and 2^53 - 1; use a string id for anything else."
        );
        this.name = "InvalidEntityKeyError";
    }
}
