/**
 * What the command needs to know about git to decide whether to suggest
 * `git init`: whether git is installed, and whether a folder is already
 * inside a repository's working tree. The command never runs `git init`
 * itself.
 */
export interface GitInspector
{
    isInstalled(): boolean;
    isInsideWorkTree(folderPath: string): Promise<boolean>;
}
