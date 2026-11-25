import type { MailMessage } from "@voltis/modules/Mail/MailMessage";

/**
 * A mail class as `send()` and `queue()` take it: the class itself, which
 * the container builds, never an instance.
 */
export type MailClass<PropsType extends object = object> = {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any -- `unknown[]` would reject every class with a typed constructor parameter.
    new (...constructorArguments: any[]): MailMessage<PropsType>;
};
