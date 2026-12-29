# Official bermooda CLI

CLI for scaffolding and managing [bermooda](https://github.com/bermooda/bermooda) ecommerce shops.

**Package:** `@bermooda/cli`  
**Command:** `bermooda`

Design document: [DESIGN.md](./DESIGN.md) (implementation handoff for agents).

## Install

```bash
npm i -g @bermooda/cli@latest
```

From this repo (development):

```bash
npm install
npm link
bermooda version --cli
```

## Quick start

```bash
bermooda install --local --dir ./my-shop -y \
  --admin-email admin@example.com \
  --admin-password 'TestPass123!' \
  --store-name 'Demo Shop'

cd my-shop
bermooda dev
```

Offline / local app checkout (skip npm download):

```bash
bermooda install --local --source /path/to/bermooda --dir ./my-shop -y \
  --admin-email admin@example.com \
  --admin-password 'TestPass123!' \
  --store-name 'Demo Shop'
```

### Contributor setup

Fork and clone [bermooda/bermooda](https://github.com/bermooda/bermooda), then
run setup inside that checkout (creates `.env`, migrates the database, and
installs the default theme via `npm run extensions:install`):

```bash
git clone https://github.com/<you>/bermooda.git
cd bermooda
npm install
npm run setup
```

Do not use `bermooda install` for platform contribution — that scaffolds a
merchant shop from the published app package.

## Commands

| Command                                           | Description                                                      |
| ------------------------------------------------- | ---------------------------------------------------------------- |
| `bermooda install [--local\|--server]`            | Download app, deps, env, DB, admin, store                        |
| `bermooda update`                                 | Update shop to latest app version (git ff-only or tarball merge) |
| `bermooda plugin add\|update\|remove\|list\|help` | Manage `app/plugins/*`                                           |
| `bermooda theme add\|update\|remove\|list\|help`  | Manage `app/themes/*`                                            |
| `bermooda mcp init`                               | Write Cursor MCP config for this shop                            |
| `bermooda dev`                                    | Dev server (no 1Password `op run`)                               |
| `bermooda start`                                  | Production server (builds if `build/` missing)                   |
| `bermooda version [--cli\|--shop]`                | Versions                                                         |
| `bermooda upgrade`                                | Upgrade this CLI globally                                        |
| `bermooda help [command]`                         | Help                                                             |

Global flags: `--cwd`, `-y` / `--yes`, `--json`, `--verbose`.

### Install flags

| Flag                                                | Description                                       |
| --------------------------------------------------- | ------------------------------------------------- |
| `--local` / `--server`                              | Install profile (SQLite vs PostgreSQL defaults)   |
| `--dir <path>`                                      | Target directory                                  |
| `--source <path>`                                   | Local bermooda app checkout (skip network)        |
| `--ref <tag\|branch>`                               | App git ref (default: `bermooda@latest` from npm) |
| `--admin-email`, `--admin-password`, `--store-name` | Bootstrap credentials                             |
| `--skip-deps`, `--skip-db`                          | Skip npm install or migrate/seed                  |
| `--force`, `--force-env`                            | Non-empty dir / overwrite `.env`                  |
| `--with-demo`                                       | Include demo catalog on server installs           |

### Plugin / theme sources

Default: install from an **npm package name** (official `@bermooda/*` packages and third-party):

```bash
bermooda plugin add @bermooda/plugin-subscriptions
bermooda theme add @bermooda/theme-paper
bermooda plugin add @bermooda/plugin-subscriptions 1.2.0
```

Alternate sources:

```bash
bermooda plugin add my-plugin --path ./packages/my-plugin
bermooda plugin add my-plugin --git https://github.com/org/plugin.git#v1
bermooda plugin add my-plugin --tarball https://example.com/plugin.tgz
bermooda theme list
```

If the npm package is not found, the CLI falls back to the bermooda registry
(when configured). Registry URL: `BERMOODA_REGISTRY_URL` or builtin stub.

### Extension dependency install scripts

`plugin add|update` and `theme add|update` install an extension's own
`dependencies` into `app/<plugins|themes>/<folder>/node_modules` with
`npm install --ignore-scripts`, so dependency `preinstall` / `postinstall`
scripts don't run third-party code with your environment. Opt in with
`BERMOODA_EXTENSION_INSTALL_SCRIPTS`: `1` / `true` / `all` for every extension,
or a comma list of `<kind>/<folder>`:

```bash
BERMOODA_EXTENSION_INSTALL_SCRIPTS=plugins/resend bermooda plugin add @bermooda/plugin-resend
```

An extension can't opt itself in. The shop's own `npm run build` uses the same
variable. `peerDependencies` and `bermooda.dependencies` merge into the shop's
`package.json` and install at the shop root with scripts on, since native addons
belong there.

If a dependency install fails, the CLI puts the shop back as it was: a new
extension is removed again, an updated one returns to its previous version, and
the shop's `package.json` and lockfile are restored.

### MCP config

`bermooda mcp init` writes `.cursor/mcp.json`, which starts the published
[`@bermooda/mcp`](https://www.npmjs.com/package/@bermooda/mcp) server with
`npx`. The file holds an admin API key, so only you can read it, and the CLI has
git ignore it: through `.git/info/exclude` in a checkout, else through
`.gitignore`. If git already tracks the file, the CLI warns you.

Run the command again to correct a config that CLI 1.5 or older wrote. If you
copied its server block elsewhere, such as Claude Desktop, replace it there too.

### Files the CLI adds to a shop

npm leaves `.gitignore` and `.npmrc` out of published packages. `install` (from
npm) and `update` (without git) write a `.gitignore` when the shop has none. If
the shop's `package.json` lists a dependency by URL, they also set
`allow-remote=root` in `.npmrc`, which npm 12 needs to install it. An
`allow-remote` you set yourself stays.

### Engine compatibility (`bermooda.engine`)

Plugins and themes must declare a semver range in `package.json` under the
`bermooda` object:

```json
{
  "bermooda": {
    "id": "my-plugin",
    "engine": ">=1.0.0"
  }
}
```

On `plugin add|update` and `theme add|update`, the CLI compares this range
against the shop root `package.json` `version`. Incompatible packages are
rejected before install (exit code 1). The shop must declare a valid semver
`version` field.

### Extension contract (`bermooda.contract`)

`bermooda.contract` says how a theme's components, or a plugin's UI (blocks
and admin or storefront routes), are written: `1` for React (what a package
without the field is) or `2` for `remix/component`.

```json
{
  "bermooda": {
    "engine": ">=0.14.0",
    "contract": 2
  }
}
```

From bermooda 0.14 the storefront runs on Remix and renders contract-2
themes and plugin UI only; it skips React ones at startup. The CLI does not
refuse them, but it warns:

- `theme add|update` and `plugin add|update` warn when the shop is 0.14 or
  later and the package is a contract-1 theme or a contract-1 plugin with UI.
- `bermooda update` lists the installed themes and plugins the updated shop
  will skip. Update each one to a contract-2 version, for example
  `bermooda theme update @bermooda/theme-default`.

Server-only plugins (hooks, providers, settings) need no field. See the
shop's `docs/themes.md` and `docs/plugins.md` for porting a React theme or
plugin.

## Exit codes

| Code | Meaning              |
| ---- | -------------------- |
| 0    | Success              |
| 1    | User / project error |
| 2    | Network / download   |
| 3    | Dependency install   |
| 4    | Database / bootstrap |
| 130  | Interrupted          |

## Requirements

- Node.js ≥ 22.22.0 for the CLI. Shops that run on the Remix v3 server (they have a `server.js`) need Node.js ≥ 24.3; `bermooda dev` detects which kind a shop is
- Network access to GitHub for remote `install` / `update` (unless `--source`)
- `git` and `tar` recommended
- Shop bootstrap uses app `scripts/cli-bootstrap.mjs` when present (admin + `shopName` + optional minimal seed)

## Development

```bash
npm install
npm test              # vitest run
npm run test:watch    # vitest watch mode
npm run lint          # oxlint + oxfmt --check
npm run fmt           # oxfmt (write)
npm link
bermooda version --cli
```

Unit tests live under `test/` and cover project detection, env generation, registry
resolve, plugin install safety, non-git update merge, bootstrap env wiring, and
command helpers.

Lint/format config matches the app repo (`.oxlintrc.json`, `.oxfmtrc.json`).

## Releasing

Releases are automated with
[release-please](https://github.com/googleapis/release-please) (no local
semantic-release dependencies). Conventional Commits on `master` drive the
version bump; merging the release PR publishes.

1. Use [Conventional Commits](https://www.conventionalcommits.org/) in PR commits
   (or the squash merge subject). Agents must follow [AGENTS.md](./AGENTS.md) and
   [`.cursor/rules/conventional-commits.mdc`](./.cursor/rules/conventional-commits.mdc).
   Bump rules:

   | Commit type                          | Release |
   | ------------------------------------ | ------- |
   | `fix:`, `perf:`, `revert:`           | patch   |
   | `feat:`                              | minor   |
   | `BREAKING CHANGE:` / `feat!:` / …    | major   |
   | `chore:`, `docs:`, `ci:`, `test:`, … | none    |

2. Merge to `master`. [`.github/workflows/publish.yml`](.github/workflows/publish.yml)
   runs [release-please-action](https://github.com/googleapis/release-please-action),
   which opens or updates a **release PR** that bumps `package.json` /
   `package-lock.json` and `CHANGELOG.md`.

3. Merge the release PR. The same workflow then:
   - tags `vX.Y.Z` and creates a GitHub Release
   - runs tests and publishes `@bermooda/cli` via
     [npm trusted publishing](https://docs.npmjs.com/trusted-publishers/) (OIDC)

No manual `npm version` or `--follow-tags` push. No `NPM_TOKEN` secret;
provenance is published automatically. You can also run the workflow manually
via **Actions → Publish → Run workflow** (useful to refresh the release PR).

### One-time npm trusted publisher setup

On the package settings page
([npmjs.com/package/@bermooda/cli](https://www.npmjs.com/package/@bermooda/cli) →
**Settings** → **Trusted Publisher**):

| Field               | Value         |
| ------------------- | ------------- |
| Organization / user | `bermooda`    |
| Repository          | `cli`         |
| Workflow filename   | `publish.yml` |
| Allowed action      | `npm publish` |

Optional: after the first OIDC publish succeeds, set publishing access to
**Require two-factor authentication and disallow tokens**, then revoke any old
automation tokens.

## Related repos

- App: https://github.com/bermooda/bermooda
- Product checklist: `docs/cli-specs.md` in the app repo
- Design: [DESIGN.md](./DESIGN.md)

## Deferred (v1)

- Full plugin marketplace UI / remote registry with many packages
- Enabling plugins via live HTTP admin API
- Docker/Fly deploy automation

## License

MIT
