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

function copyTemplate(sourceDir: string, targetDir: string, projectName: string): void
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
            copyTemplate(sourcePath, targetPath, projectName);
        }
        else if (isTextFile(sourcePath))
        {
            const content = readFileSync(sourcePath, 'utf-8');
            writeFileSync(targetPath, content.replaceAll('{{projectName}}', () => projectName), 'utf-8');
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
    const targetDir = resolve(process.cwd(), projectName);

    if (existsSync(targetDir))
    {
        console.error(`Error: directory "${projectName}" already exists.`);
        process.exit(1);
    }

    console.log(`Scaffolding "${projectName}"...`);

    copyTemplate(TEMPLATE_DIR, targetDir, projectName);

    console.log('\nDone! Your new Voltis application is ready.\n');
    console.log('Next steps:\n');
    console.log(`  cd ${projectName}`);
    console.log('  bun install');
    console.log('  bun run dev\n');
}

run();
