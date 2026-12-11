import { DomainModelError } from "#voltis/modules/Domain/Errors/DomainModelError";
import type { InvalidEntityKeyReason } from "#voltis/modules/Domain/Types/InvalidEntityKeyReason";

/**
 * Thrown by `Identity.of()` for an id no entity can be identified by: a
 * numeric id that is not a safe integer, or a string id holding a lone
 * surrogate. `reason` names which. The message names the kind of id,
 * never the id itself.
 */
export class InvalidEntityKeyError extends DomainModelError
{
    public static override readonly displayName: string = "InvalidEntityKeyError";

    public override readonly code = "domain-invalid-entity-key" as const;
    public readonly reason: InvalidEntityKeyReason;

    public constructor(reason: InvalidEntityKeyReason, options?: { cause?: unknown })
    {
        super(InvalidEntityKeyError.messageFor(reason), options);
        this.name = "InvalidEntityKeyError";
        this.reason = reason;
    }

    private static messageFor(reason: InvalidEntityKeyReason): string
    {
        switch (reason)
        {
            case "unsafe-integer":
                return "Identity.of() was given a numeric id that is not a safe integer. A numeric id must be a " +
                    "whole number between -(2^53 - 1) and 2^53 - 1; use a string id for anything else.";
            case "lone-surrogate":
                return "Identity.of() was given a string id holding a lone surrogate, half of a UTF-16 pair, " +
                    "which has no UTF-8 form, so no database column can store the id as written. Check the id " +
                    "with isWellFormed(), or replace such characters deliberately with toWellFormed().";
        }
    }
}
