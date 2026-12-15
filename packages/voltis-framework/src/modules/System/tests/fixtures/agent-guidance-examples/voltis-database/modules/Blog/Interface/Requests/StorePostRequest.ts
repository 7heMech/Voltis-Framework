import { RequestValidation, v } from 'voltis/validation';

export class StorePostRequest extends RequestValidation
{
    public override schema()
    {
        return v.schema({
            title: v.string().required().max(200),
            slug: v.string().required().max(200),
            body: v.string().required(),
        });
    }
}
