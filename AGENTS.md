# AI Agent Instructions for Ferrotune

**Ferrotune** is a self-hosted music server written in Rust, with a web client
(also shipped as a Tauri desktop app) and a native Android client. All clients
use the JSON API under `/api` (port 4040).

## Read the guide for the part you change

This file covers what applies everywhere. Each part has its own guide with
conventions and the existing helpers to reuse; **read it before changing code
there**, also if your tool doesn't load it automatically.

| Path | What | Guide |
|------|------|-------|
| `src/`, `migrations/`, `tests/` | Rust server: Axum API, SQLite/Postgres through SeaORM, scanner, transcoding | [src/AGENTS.md](src/AGENTS.md) |
| `client/`, `cast-receiver/` | Vite/React web client, Playwright tests (`client/e2e/`), Cast receiver | [client/AGENTS.md](client/AGENTS.md) |
| `android/` | Kotlin/Compose Android client | [android/AGENTS.md](android/AGENTS.md) |

More detail: [docs/TESTING.md](docs/TESTING.md) (testing guide and known e2e
traps), [docs/DESIGN_NOTES.md](docs/DESIGN_NOTES.md) (non-obvious session,
scanner, tagging and play-history behaviour),
[docs/ENVIRONMENT.md](docs/ENVIRONMENT.md) (server settings).

## Commands

Tasks run through [Moon](https://moonrepo.dev/) (`moon run <task>`,
`moon run <project>:<task>`, `moon run :<task>` for all projects). Prefer them to
raw commands: they cache results and run what they depend on, such as code
generation. `moon query tasks` lists them all.

```bash
moon run pre-ci                 # everything that must pass before you finish
moon run :fmt                   # format everything
moon run dev                    # backend dev server
moon run client:dev             # web dev server
moon run generate-bindings      # TypeScript types from Rust structs

moon run test-unit              # backend unit tests
moon run test-integration       # backend API tests (Hurl and Rust)
moon run test-integration-postgres  # the same Hurl tests on Postgres (Docker)
moon run lint                   # clippy
moon run client:test-e2e        # all Playwright tests
moon run client:typecheck       # also client:lint

# One Hurl file / one Playwright file (after client:build and build)
cargo test --test integration tagger
cd client && pnpm exec playwright test queue.spec.ts
```

Android tasks need their own shell: `nix develop .#android`.

## Rules

- **Tests**: every implementation includes tests: Hurl or Rust for the backend,
  Playwright for the web client, JVM tests for Android. A bug fix gets a test
  that fails without it. Wait for a specific state or request, never a timeout.
- **Finish** with `moon run pre-ci`.
- **Reuse before writing**: check the guide's helper tables first. When you add,
  rename or remove a shared helper, update its row in the same change. Keep rows
  to what the code can't tell; long explanations belong in `docs/`.
- **Contracts**: Rust structs are the source of truth. `ts_rs` generates the
  TypeScript types and those generate the Kotlin DTOs; never edit generated files.
- **Filtering and sorting** happen on the server, never in a client. The server
  also builds playback queues from a source plus its filter and sort, so huge
  lists start without loading them first.
- **Clients behave alike**: web and Android share server-synced preferences and
  the same rules for queues and sorting. When you change one, check the other.

## Legacy / backwards-compatibility code

This project has exactly one deployed user (the maintainer). It is almost never necessary to keep legacy code paths, shims, one-off data migrations, deprecated field fallbacks, or "just in case an old client does X" branches. **Before writing any such code, ask the user whether backwards compatibility is actually required.** Default to removing legacy code rather than preserving it. If in doubt, ask.

Examples of code that usually should be deleted rather than retained:
- One-shot data migrations guarded by a "migration_complete" flag (the migration has already run).
- Fallback code paths for old config/request/response shapes.
- Dual-writing to both old and new schemas.
- `#[deprecated]` wrappers with no internal callers.
