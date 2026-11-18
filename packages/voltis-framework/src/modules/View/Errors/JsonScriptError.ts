import { ViewError } from "@voltis/modules/View/Errors/ViewError";

/**
 * Thrown by `jsonScript()` when it cannot write its data block: the
 * element id is missing, or the data has no JSON form, such as
 * `undefined`, a function, a `bigint`, or an object that holds itself.
 */
export class JsonScriptError extends ViewError
{
    public static override readonly displayName: string = "JsonScriptError";

    public override readonly code = "view-json-script" as const;

    public constructor(explanation: string, options?: { cause?: unknown })
    {
        super(`jsonScript() cannot write its data block: ${explanation}`, options);
        this.name = "JsonScriptError";
    }
}
