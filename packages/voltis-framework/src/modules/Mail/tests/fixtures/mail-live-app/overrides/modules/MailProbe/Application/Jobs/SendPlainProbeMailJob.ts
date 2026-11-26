// Composed over `queue-live-app` as `modules/MailProbe/Application/Jobs/SendPlainProbeMailJob.ts`.
import { Job } from "@voltis/modules/Application/Job";
import type { MailManager } from "@voltis/modules/Mail/MailManager";
import { PlainProbeMail } from "../Mail/PlainProbeMail";

/**
 * A job of the application's own that sends a `PlainProbeMail` to
 * ada@example.test through the `MailManager` its constructor takes. The
 * container finds that manager by the type its parameter names, as it
 * does for any class of an application's, so a worker run from a
 * minified build can only build this job when the module registered the
 * manager under the name an application writes.
 */
export class SendPlainProbeMailJob extends Job<{ readonly note: string }>
{
    public constructor(private readonly mails: MailManager)
    {
        super();
    }

    public async handle(): Promise<void>
    {
        await this.mails.to("ada@example.test").send(PlainProbeMail, { note: this.payload.note });
    }
}
