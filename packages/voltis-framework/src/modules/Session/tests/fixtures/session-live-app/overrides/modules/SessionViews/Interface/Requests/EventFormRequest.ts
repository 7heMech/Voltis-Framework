// Composed over `live-app` as `modules/SessionViews/Interface/Requests/EventFormRequest.ts`.
import { RequestValidation, v } from "#voltis/modules/Validation/main";

// The form's rules: a title of at least three characters and a password
// of at least twelve, so a short one of each fails both.
export class EventFormRequest extends RequestValidation
{
    public override schema()
    {
        return v.schema({
            title: v.string().required().min(3),
            password: v.string().required().min(12),
        });
    }
}
