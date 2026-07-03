/**
 * Stub for `create:request` — a `RequestValidation` form-request class
 * consumed via `await context.request.validate({{ className }})`.
 */
export const requestStub: string = `import { RequestValidation, v } from 'voltis/validation';

export class {{ className }} extends RequestValidation
{
    public override schema()
    {
        return v.schema({
            // TODO: declare the request's fields.
            name: v.string().required().min(2),
        });
    }
}
`;
