import { basename, isAbsolute, join, normalize } from "node:path";
import { ThrownValueDescriber } from "@voltis/modules/ExceptionHandling/ThrownValueDescriber";
import { MailAttachmentRules } from "@voltis/modules/Mail/Composition/MailAttachmentRules";
import { MailTextRules } from "@voltis/modules/Mail/Composition/MailTextRules";
import { MailAttachmentProblem } from "@voltis/modules/Mail/Enums/MailAttachmentProblem";
import { MailAttachmentError } from "@voltis/modules/Mail/Errors/MailAttachmentError";
import type { MailFileContent } from "@voltis/modules/Mail/Types/MailFileContent";
import { LocalFile } from "@voltis/modules/Storage/LocalFile";

/**
 * Reads a file an email carries from the local disk: an attachment named
 * by its path, or an image a mail view embeds.
 *
 * The path is the application's own code's to give, never a visitor's.
 * A relative one is read from the application's root folder. What is
 * read must be a regular file reached with no symbolic link on the way:
 * a directory, a link, and a path that leads through a link are each
 * refused, so a link put where a file was expected cannot attach the
 * file it points to. The application's root folder may itself be reached
 * through a link, as a deployment's current release often is.
 *
 * The file is read whole into memory, since a driver is handed content,
 * never a path.
 */
export class MailFileReader
{
    public static readonly displayName: string = "MailFileReader";

    /** How much of the system's own message about a file an error repeats. */
    private static readonly MAXIMUM_DISK_REASON_LENGTH: number = 300;

    /**
     * The application's root folder with every link on the way to it
     * followed, found at the first relative path and kept.
     */
    private realBasePath: string | null = null;

    public constructor(private readonly applicationBasePath: string) {}

    /** `usage` names what the file is for in a refusal: "attachment" or "embedded image". */
    public async read(path: unknown, usage: string): Promise<MailFileContent>
    {
        if (typeof path !== "string" || path.trim() === "" || path.includes("\0"))
        {
            throw new MailAttachmentError(
                MailAttachmentProblem.InvalidPath,
                `The path of an ${usage} must be text, and not empty.`
            );
        }

        const absolutePath = isAbsolute(path) ? normalize(path) : join(await this.realPathOfApplication(), path);
        const file = new LocalFile(absolutePath);
        const description = await MailFileReader.translatingDiskError(path, usage, async () => await file.describe());

        if (description.outcome === "missing")
        {
            throw new MailAttachmentError(
                MailAttachmentProblem.Missing,
                `The ${usage} ${MailAttachmentRules.quotePathForMessage(path)} cannot be read: no file is at that path on this ` +
                "host. A directory and a symbolic link are not read. A mail is sent by the process that sends " +
                "it, which for a queued mail is a queue worker, so the file must be on that host."
            );
        }

        const realPath = await MailFileReader.translatingDiskError(path, usage, async () => await file.realPath());

        if (realPath !== absolutePath)
        {
            throw new MailAttachmentError(
                MailAttachmentProblem.ReachedThroughLink,
                `The ${usage} ${MailAttachmentRules.quotePathForMessage(path)} cannot be read: its path leads through a ` +
                "symbolic link, so the file read would not be the one the path names. Give the path the file is " +
                "really at."
            );
        }

        return {
            bytes: await MailFileReader.translatingDiskError(path, usage, async () => await file.bytes()),
            fileName: basename(absolutePath),
            mediaType: file.mediaType,
        };
    }

    /** Runs one read of the disk, and names the file in the error when the disk refuses it. */
    private static async translatingDiskError<ResultType>(
        path: string,
        usage: string,
        readDisk: () => Promise<ResultType>
    ): Promise<ResultType>
    {
        try
        {
            return await readDisk();
        }
        catch (diskError)
        {
            throw new MailAttachmentError(
                MailAttachmentProblem.Unreadable,
                `The ${usage} ${MailAttachmentRules.quotePathForMessage(path)} cannot be read: ` +
                // The system's own message can repeat the whole path, however long.
                `${MailTextRules.excerptForMessage(ThrownValueDescriber.messageOf(diskError), MailFileReader.MAXIMUM_DISK_REASON_LENGTH)}`,
                { cause: diskError }
            );
        }
    }

    private async realPathOfApplication(): Promise<string>
    {
        this.realBasePath ??= await new LocalFile(this.applicationBasePath).realPath() ?? this.applicationBasePath;

        return this.realBasePath;
    }
}
