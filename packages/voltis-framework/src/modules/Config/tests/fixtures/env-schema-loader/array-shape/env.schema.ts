// An array is still typeof 'object' — the loader must reject it explicitly so an
// array never passes for "a schema object".
export const envSchema = ["APP_NAME"];
