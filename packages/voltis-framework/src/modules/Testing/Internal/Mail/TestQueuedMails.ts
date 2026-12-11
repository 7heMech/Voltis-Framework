import type { QueuedMailData } from "#voltis/modules/Mail/Types/QueuedMailData";

/**
 * Queued mails as the queue stores them, for the suites that hand the
 * Mail module a stored mail directly, with no `queue()` call to write
 * one. Each is for the mailer `primary`, to `ada@example.test`, with no
 * other recipient and no sender named, under one fixed message id.
 */
export class TestQueuedMails
{
    public static readonly displayName: string = "TestQueuedMails";

    /** The message id every stored test mail carries unless a case names another. */
    public static readonly MESSAGE_ID: string = "<5f0c1c2e-1111-4222-8333-444455556666@example.test>";

    /** A stored inline mail, with a subject, a text body and no custom header, and `overrides` over it. */
    public static inline(overrides: Partial<QueuedMailData> = {}): QueuedMailData
    {
        return {
            version: 1,
            messageId: TestQueuedMails.MESSAGE_ID,
            mailer: "primary",
            mail: { kind: "inline", subject: "Stored subject", text: "Stored body", headers: {} },
            to: [{ address: "ada@example.test", name: null }],
            cc: [],
            bcc: [],
            replyTo: [],
            from: null,
            ...overrides,
        };
    }

    /**
     * A stored mail class, named by the key the container finds it again
     * by and by its class name, with its props, and `overrides` over it.
     */
    public static ofClass(classKey: string, className: string, props: object, overrides: Partial<QueuedMailData> = {}): QueuedMailData
    {
        return TestQueuedMails.inline({
            mail: { kind: "class", classKey: classKey, className: className, props: props },
            ...overrides,
        });
    }
}
