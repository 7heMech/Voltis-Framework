#!/usr/bin/env bun

import { fileURLToPath } from "node:url";

import packageDefinition from "../package.json" with { type: "json" };
import { ConsoleOutput } from "../src/ConsoleOutput";
import { CreateVoltisCommand } from "../src/CreateVoltisCommand";
import { GitCommandInspector } from "../src/GitCommandInspector";
import { SpawningBunCommandRunner } from "../src/SpawningBunCommandRunner";

const output = new ConsoleOutput();
const command = new CreateVoltisCommand({
    templateRoot: fileURLToPath(new URL("../template/", import.meta.url)),
    workingDirectory: process.cwd(),
    creatorVersion: packageDefinition.version,
    bun: new SpawningBunCommandRunner(output),
    git: new GitCommandInspector(),
    output,
    askForProjectName: () => prompt("Project name:"),
});

process.exitCode = await command.run(process.argv.slice(2));
