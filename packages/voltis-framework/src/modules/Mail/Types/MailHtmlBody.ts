import type { MailView } from "#voltis/modules/Mail/MailView";
import type { Template } from "#voltis/modules/View/Template";

/** What a mail's HTML body is written as: a mail view, or an `html` template for a short one. */
export type MailHtmlBody = MailView<object> | Template;
