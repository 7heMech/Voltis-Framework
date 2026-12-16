import type { RequestInputSurface } from "#voltis/modules/Http/Enums/RequestInputSurface";
import { InputLimitExceededException } from "#voltis/modules/Http/Exceptions/InputLimitExceededException";
import { MalformedInputException } from "#voltis/modules/Http/Exceptions/MalformedInputException";
import {
    KeyExpansionError,
    MaxFieldCountExceededError,
    MaxNestingDepthExceededError,
} from "#voltis/modules/Utilities/BracketKeyExpander/Errors/KeyExpansionError";

/**
 * Turns an error the bracket-key expander throws into the `400` the
 * request answers, for the form body (`BodyInputs`) and the query string
 * (`QueryInputs`) alike. The expander knows nothing of HTTP or of
 * settings, so the two limits it enforces are named here: a key nested
 * too deeply is past `http.bracketExpansion.maxDepth`, and too many
 * fields past `http.bracketExpansion.maxFields`, each an
 * `InputLimitExceededException`. Any other expansion error is a plain
 * `MalformedInputException`. The engine's error is kept as the cause.
 */
export class KeyExpansionErrorTranslator
{
    public static toHttpException(error: KeyExpansionError, surface: RequestInputSurface): MalformedInputException
    {
        const message = `The request ${surface} could not be expanded: ${error.message}`;

        if (error instanceof MaxNestingDepthExceededError)
        {
            return new InputLimitExceededException(message, "http.bracketExpansion.maxDepth", error.maxDepth, { cause: error });
        }

        if (error instanceof MaxFieldCountExceededError)
        {
            return new InputLimitExceededException(message, "http.bracketExpansion.maxFields", error.maxFields, { cause: error });
        }

        return new MalformedInputException(message, { cause: error });
    }
}
