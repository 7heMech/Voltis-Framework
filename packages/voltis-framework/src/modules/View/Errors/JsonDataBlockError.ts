import { ViewError } from "@voltis/modules/View/Errors/ViewError";

/**
 * Thrown by `jsonDataBlock()` when it cannot write its data block: the
 * element id is missing, or the data has no JSON form, such as
 * `undefined`, a function, a `bigint`, or an object that holds itself.
 */
export class JsonDataBlockError extends ViewError
{
    public static override readonly displayName: string = "JsonDataBlockError";

    public override readonly code = "view-json-data-block" as const;

    public constructor(explanation: string, options?: { cause?: unknown })
    {
        super(`jsonDataBlock() cannot write its data block: ${explanation}`, options);
        this.name = "JsonDataBlockError";
    }
}
