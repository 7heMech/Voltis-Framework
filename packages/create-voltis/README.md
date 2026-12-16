# create-voltis

Makes a new [Voltis](https://www.npmjs.com/package/voltis) app: a TypeScript server on Bun, a Vue 3 front end built by Vite, and a starter kit for signing people in.

```bash
bun create voltis my-app
```

You need Bun 1.4.5 or a later 1.4 release, on Ubuntu Linux or macOS. Run with no name, the command asks for one.

## What it does

1. Copies the starter into a new folder, `my-app/`, or into an empty one.
2. Writes `.env` from `.env.example`, with the app's name in it.
3. Installs the dependencies with `bun install`.
4. Sets the app's key in `.env` with `bun voltis key:generate`.
5. Prints what to run next, and suggests `git init` when git is installed and the folder is not inside a repository.

Then start the app:

```bash
cd my-app
```

```bash
bun run dev
```

## Options

| Option | What it does |
| --- | --- |
| `--no-install` | Copies the starter and writes `.env`, and leaves `bun install` and `bun voltis key:generate` to you. |
| `--help` | Shows every option. |
| `--version` | Shows the version of `create-voltis`. |

## Versions

`create-voltis` keeps its major and minor equal to Voltis's, so it makes an app on the Voltis minor it belongs to, asking for that minor's patch releases (`"voltis": "~0.1.0"`). While Voltis is at `0.x`, a minor release may break an app and a patch release never does.

## Documentation

[Installation](https://github.com/PointOneLabs/Voltis-Framework/blob/master/packages/voltis-framework/docs/getting-started/installation.md) covers the command, the editor, AI agents and upgrading, and the new app holds the documentation for its version in `node_modules/voltis/docs/`.

## Licence

Apache-2.0.
