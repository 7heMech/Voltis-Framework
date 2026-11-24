import { basename, dirname, join, resolve, extname } from 'node:path';
import { existsSync, mkdirSync, readdirSync, statSync, readFileSync, writeFileSync, copyFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const CLI_FILE_PATH = fileURLToPath(import.meta.url);
const CLI_DIRECTORY_PATH = dirname(CLI_FILE_PATH);
const TEMPLATE_DIR = resolve(CLI_DIRECTORY_PATH, '..', 'template');

const TEXT_EXTENSIONS = new Set([
    '.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs',
    '.json', '.jsonc',
    '.md', '.txt',
    '.html', '.css', '.scss', '.sass',
    '.yaml', '.yml', '.toml',
]);

const TEXT_FILE_NAMES = new Set([
    '.gitignore',
    '.gitattributes',
    '.gitkeep',
    '.editorconfig',
    '.nvmrc',
    '.prettierrc',
    '.eslintrc',
    'dockerfile',
    'makefile',
    'procfile',
    'license',
]);

type TemplateVariables = {
    packageName: string;
    applicationName: string;
};

function isTextFile(filePath: string): boolean
{
    const fileName = basename(filePath).toLowerCase();
    const ext = extname(fileName).toLowerCase();

    if (TEXT_FILE_NAMES.has(fileName))
    {
        return true;
    }

    if (fileName === '.env' || fileName.startsWith('.env.'))
    {
        return true;
    }

    return TEXT_EXTENSIONS.has(ext);
}

function resolveProjectName(): string
{
    const arg = process.argv[2];

    if (arg && arg.trim().length > 0)
    {
        return arg.trim();
    }

    const answer = prompt('Project name:');

    if (!answer || answer.trim().length === 0)
    {
        console.error('Project name is required.');
        process.exit(1);
    }

    return answer.trim();
}

function normalisePackageName(projectName: string): string
{
    const packageName = projectName
        .trim()
        .toLowerCase()
        .replace(/[\s_]+/g, '-')           // spaces and underscores become hyphens
        .replace(/[^a-z0-9.-]+/g, '-')     // anything not alphanumeric, dot, or hyphen becomes a hyphen
        .replace(/-+/g, '-')               // collapse consecutive hyphens into one
        .replace(/\.+/g, '.')              // collapse consecutive dots into one
        .replace(/^[.-]+|[.-]+$/g, '');    // strip leading and trailing dots or hyphens

    if (packageName.length === 0)
    {
        console.error('Project name must contain at least one letter or number.');
        process.exit(1);
    }

    return packageName;
}

function escapeSingleQuotedTypeScriptString(value: string): string
{
    return value
        .replace(/\\/g, '\\\\')
        .replace(/'/g, '\\\'')
        .replace(/\r/g, '\\r')
        .replace(/\n/g, '\\n')
        .replace(/\u2028/g, '\\u2028')
        .replace(/\u2029/g, '\\u2029');
}

function createTemplateVariables(projectName: string): TemplateVariables
{
    return {
        packageName: normalisePackageName(projectName),
        applicationName: escapeSingleQuotedTypeScriptString(projectName),
    };
}

function replaceTemplateVariables(content: string, templateVariables: TemplateVariables): string
{
    let nextContent = content;

    for (const [templateVariableName, templateVariableValue] of Object.entries(templateVariables))
    {
        nextContent = nextContent.replaceAll(`{{${templateVariableName}}}`, () => templateVariableValue);
    }

    return nextContent;
}

function copyTemplate(sourceDir: string, targetDir: string, templateVariables: TemplateVariables): void
{
    if (!existsSync(targetDir))
    {
        mkdirSync(targetDir, { recursive: true });
    }

    for (const entry of readdirSync(sourceDir))
    {
        const sourcePath = join(sourceDir, entry);
        const targetPath = join(targetDir, entry);

        if (statSync(sourcePath).isDirectory())
        {
            copyTemplate(sourcePath, targetPath, templateVariables);
        }
        else if (isTextFile(sourcePath))
        {
            const content = readFileSync(sourcePath, 'utf-8');
            writeFileSync(targetPath, replaceTemplateVariables(content, templateVariables), 'utf-8');
        }
        else
        {
            copyFileSync(sourcePath, targetPath);
        }
    }
}

async function run(): Promise<void>
{
    console.log('Creating a new Voltis application...\n');

    const projectName = resolveProjectName();
    const templateVariables = createTemplateVariables(projectName);
    const targetDir = resolve(process.cwd(), projectName);

    if (existsSync(targetDir))
    {
        console.error(`Error: directory "${projectName}" already exists.`);
        process.exit(1);
    }

    console.log(`Scaffolding "${projectName}"...`);

    copyTemplate(TEMPLATE_DIR, targetDir, templateVariables);

    console.log('\nDone! Your new Voltis application is ready.\n');
    console.log('Next steps:\n');
    console.log(`  cd "${projectName}"`);
    console.log('  bun install');
    console.log('  cp .env.example .env');
    // A fresh app cannot boot without APP_KEY — generating it belongs in
    // the first-run steps, before the dev server ever starts.
    console.log('  bun voltis key:generate');
    console.log('  bun run dev\n');
    console.log('Then open the address `bun run dev` prints, which shows the welcome page.\n');
}

run();
