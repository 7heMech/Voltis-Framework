import { ViewError } from "#voltis/modules/View/Errors/ViewError";

/**
 * Thrown when a sanitisation policy is asked to keep something no policy
 * may keep, such as a `<script>` tag or an event-handler attribute, or is
 * given a name that is not a tag, attribute or class name. Also thrown
 * when the sanitiser is handed something that is not a policy.
 *
 * It is thrown where the policy is built, which is normally when a file
 * loads, so a policy that would let script through never reaches a
 * request.
 */
export class InvalidSanitisationPolicyError extends ViewError
{
    public static override readonly displayName: string = "InvalidSanitisationPolicyError";

    public override readonly code = "view-invalid-sanitisation-policy" as const;

    public constructor(explanation: string, options?: { cause?: unknown })
    {
        super(`The sanitisation policy is not valid: ${explanation}`, options);
        this.name = "InvalidSanitisationPolicyError";
    }
}
