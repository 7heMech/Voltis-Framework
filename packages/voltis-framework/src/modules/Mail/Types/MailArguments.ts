import type { NoMailProps } from "#voltis/modules/Mail/Types/NoMailProps";

/**
 * What follows a mail class in `send()`: its props, which a class that
 * takes none may leave out.
 */
export type MailArguments<PropsType extends object> = [PropsType] extends [NoMailProps]
    ? [props?: PropsType]
    : [props: NoInfer<PropsType>];
