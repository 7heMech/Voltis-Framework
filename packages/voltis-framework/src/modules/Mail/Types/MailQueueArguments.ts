import type { MailQueueOptions } from "@voltis/modules/Mail/Types/MailQueueOptions";
import type { NoMailProps } from "@voltis/modules/Mail/Types/NoMailProps";

/**
 * What follows a mail class in `queue()`: its props, which a class that
 * takes none may leave out, then the call's options.
 */
export type MailQueueArguments<PropsType extends object> = [PropsType] extends [NoMailProps]
    ? [props?: PropsType, options?: MailQueueOptions]
    : [props: NoInfer<PropsType>, options?: MailQueueOptions];
