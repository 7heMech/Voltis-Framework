/**
 * Stub for `create:controller` — mirrors the canonical userland
 * controller shape verbatim: a file-local `...Definition` class owning
 * the actions, exposed through `bindController` so route files get the
 * `{{ className }}.index` reference form.
 */
export const controllerStub: string = `import { Context, Controller, HttpResponse, bindController } from 'voltis/http';

export class {{ className }}Definition extends Controller
{
    public static readonly displayName: string = '{{ className }}';

    public async index(context: Context): Promise<HttpResponse>
    {
        // TODO: implement the action.

        return context.response.json({
            message: '{{ className }} ready.',
        });
    }
}

export const {{ className }} = bindController({{ className }}Definition);
`;
