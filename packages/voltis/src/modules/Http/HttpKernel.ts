import { Context } from "@voltis/modules/Http/Context";

export class HttpKernel
{
    public constructor()
    {

    }

    public handle(context: Context): Response
    {

        return context.response.toBunResponse();
    }
}
