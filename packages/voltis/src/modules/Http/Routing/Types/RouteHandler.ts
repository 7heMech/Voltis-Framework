import type { Context } from "@voltis/modules/Http/Context";

export type RouteHandler = (context: Context) => void | Promise<void>;
