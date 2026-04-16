import { join, resolve } from 'node:path';
import { existsSync, mkdirSync, readdirSync, statSync, readFileSync, writeFileSync } from 'node:fs';

const TEMPLATE_DIR = join(import.meta.dir, '..', 'template');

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
        else
        {
            const content = readFileSync(sourcePath, 'utf-8');
            writeFileSync(targetPath, content.replaceAll('{{projectName}}', () => projectName), 'utf-8');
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
