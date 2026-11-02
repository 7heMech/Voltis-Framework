// Composed over `live-app` as `modules/Wiki/Interface/Requests/WriteRevisionRequest.ts`.
import { RequestValidation, v } from "@voltis/modules/Validation/main";

// A revision as a client submits it: the fields the schema declares are
// all validate() hands back, so the controller can spread them onto a row.
export class WriteRevisionRequest extends RequestValidation
{
    public override schema()
    {
        return v.schema({
            slug: v.string().required(),
            note: v.string().required(),
        });
    }
}
