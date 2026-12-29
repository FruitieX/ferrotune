# Environment Variables

Ferrotune is configured primarily through `FERROTUNE_*` environment variables. This page documents the variables currently wired into the server runtime, background jobs, and test helpers.

## Common Runtime Configuration

| Variable | Default | Description |
|----------|---------|-------------|
| `FERROTUNE_DATABASE_URL` | unset | Selects the database backend. When unset, Ferrotune falls back to SQLite. Accepted formats: `sqlite:///absolute/path/to/file.db`, `sqlite:relative.db`, `postgres://user:pw@host:5432/dbname`, `postgresql://...`. |
| `FERROTUNE_DATA_DIR` | platform-specific local data dir + `/ferrotune` | Base directory for Ferrotune data. When `FERROTUNE_DATABASE_URL` is unset, the default SQLite database path becomes `$FERROTUNE_DATA_DIR/ferrotune.db`. When this variable is set, cache data is stored under `$FERROTUNE_DATA_DIR/cache/`. |
| `FERROTUNE_HOST` | `127.0.0.1` | Server bind address. The `ferrotune serve --host ...` CLI flag overrides this environment variable. |
| `FERROTUNE_PORT` | `4040` | Server bind port. The `ferrotune serve --port ...` CLI flag overrides this environment variable. |
| `FERROTUNE_TRANSCODE_CACHE_PATH` | system temp dir + `/ferrotune/transcodes` | Directory used for the byte-range-addressable transcode cache. Useful when you want the transcode cache on a dedicated or ephemeral volume. |
| `FERROTUNE_TRANSCODE_CACHE_MAX_MB` | `10240` | Maximum transcode cache size in MiB before LRU eviction. |
| `FERROTUNE_LRCLIB` | unset / false | Set to `true` or `1` to offer manual lyrics lookup in the web tagger. Each search requires confirmation and sends the song title, artist, album and duration to LRCLIB from the server’s IP address. Local lyrics work with this disabled. |

## Logging

Ferrotune logs through `tracing_subscriber` and honors the standard `RUST_LOG` environment variable. Without `RUST_LOG`, the server defaults to `ferrotune=info,tower_http=info`. For production incident debugging, prefer this first:

```bash
RUST_LOG=ferrotune=debug,tower_http=info
```

This enables Ferrotune's own stream/transcode/API diagnostics while avoiding broad lower-level HTTP debug noise. Logs can reveal listening activity, song ids, request timing, and library paths, so avoid retaining or sharing them more widely than needed. Do not enable header-level request logging unless Authorization and token-bearing query parameters are verified as redacted.

## CORS Configuration

These variables only matter when the server is bound to a non-local host. When running on `127.0.0.1` or `localhost`, Ferrotune allows any origin for local development.

| Variable | Default | Description |
|----------|---------|-------------|
| `FERROTUNE_CORS_ALLOWED_ORIGINS` | unset | Comma-separated allowlist of extra origins. If unset, Ferrotune automatically allows its own origin; localhost deployments also include common development origins. Tauri app origins are always allowed. |
| `FERROTUNE_FEEDBACK_URL` | unset | Base URL of a [feedback-hub](https://github.com/FruitieX/feedback-hub)-compatible service. Advertised to clients in `GET /api/ping` as `feedbackUrl`; the native Android app then shows a small feedback button that sends reports with annotated screenshots there. Unset hides the button. |
| `FERROTUNE_FCM_SERVICE_ACCOUNT` | unset | Firebase service account key (the JSON itself, or a path to the JSON file) for Firebase Cloud Messaging. Advertised as `pushEnabled` in `GET /api/ping`; the native Android app then registers its push token, idle phones appear in the connected-clients lists, and handing playback to one wakes it with a push. Unset disables push wake-ups. |
| `FERROTUNE_CORS_ALLOW_ANY` | unset / false | If set to `true` or `1`, allows any origin. This is unsafe for production deployments. |

## Passkey Sign-In (OIDC)

Optional sign-in through an OpenID Connect provider such as Pocket ID. With none of these set, only password sign-in exists. When configured, the web client and the native Android app lead with "Sign in with passkey" and keep password sign-in as a fallback. The server is the relying party (confidential client, authorization code + PKCE); clients get a normal year-long sliding session, never provider tokens. Register `<FERROTUNE_PUBLIC_URL>/api/auth/oidc/callback` as the client's callback URL at the provider.

| Variable | Default | Description |
|----------|---------|-------------|
| `FERROTUNE_OIDC_ISSUER` | unset | Provider issuer URL, e.g. `https://id.example.org` (discovery is read from `/.well-known/openid-configuration`). |
| `FERROTUNE_OIDC_CLIENT_ID` | unset | Client id at the provider. |
| `FERROTUNE_OIDC_CLIENT_SECRET` | unset | Client secret. Keep it in a secret store. |
| `FERROTUNE_PUBLIC_URL` | unset | Public origin of this server, e.g. `https://music.example.org`. Required with OIDC; gives the callback URL and the web client's `/login/callback`. |
| `FERROTUNE_OIDC_ALLOWED_GROUPS` | unset | Comma-separated groups; sign-in needs membership in one of them. Unset allows anyone the provider lets through. |
| `FERROTUNE_OIDC_ADMIN_GROUP` | unset | Members of this group get the admin flag at each sign-in, everyone else loses it. Unset leaves admin flags alone. |
| `FERROTUNE_OIDC_USER_MAP` | unset | `provideruser:localuser,…` for local accounts whose names differ from the provider usernames. Others link by case-insensitive username match; provider accounts without a local user get a new password-less account with access to all libraries. Links are stored by issuer + subject (`user_oidc_identities`), so later renames don't matter. |
| `FERROTUNE_OIDC_REDIRECT_URIS` | unset | Extra comma-separated client URIs a sign-in may return to (e.g. a dev server's `http://localhost:3000/login/callback`). `<FERROTUNE_PUBLIC_URL>/login/callback` and the Android app's `ferrotune://oidc/callback` are always allowed; anything else is refused. |

Setting some of `FERROTUNE_OIDC_ISSUER`/`_CLIENT_ID`/`_CLIENT_SECRET` without the rest (or without `FERROTUNE_PUBLIC_URL`) fails startup.

## Scanning And Analysis

These variables affect background audio analysis during library scans.

| Variable | Default | Description |
|----------|---------|-------------|
| `FERROTUNE_ANALYSIS_CONCURRENCY` | `min(available CPUs, 4)` | Limits concurrent ReplayGain, waveform, and bliss analysis work so large scans do not overcommit memory. |
| `FERROTUNE_BLISS_MAX_DURATION_SECS` | `1200` | Skips bliss similarity analysis for tracks longer than the configured number of seconds. Only relevant when bliss analysis is enabled. |

## Database Tuning

| Variable | Default | Description |
|----------|---------|-------------|
| `FERROTUNE_DB_MAX_CONNECTIONS` | driver default | Maximum database pool connections (driver default: 10). Applies to both SQLite and PostgreSQL. Don't carry a low SQLite limit over to PostgreSQL: with 1, every request waits for all others' queries. |
| `FERROTUNE_DB_JOURNAL_MODE` | driver default | SQLite only. Valid values: `delete`, `truncate`, `persist`, `memory`, `wal`, `off`. |
| `FERROTUNE_DB_SYNCHRONOUS` | driver default | SQLite only. Valid values: `off`, `normal`, `full`, `extra`. |
| `FERROTUNE_DB_LOCKING_MODE` | driver default | SQLite only. Valid values: `normal`, `exclusive`. |
| `FERROTUNE_DB_BUSY_TIMEOUT` | driver default | SQLite only. Busy timeout in seconds. |

## Testing And CI

These variables are intended for automated tests and other controlled environments rather than normal deployments.

| Variable | Default | Description |
|----------|---------|-------------|
| `FERROTUNE_TESTING` | unset / false | Enables testing-only API endpoints such as state reset helpers under `/api/testing/*`. |
| `FERROTUNE_TEST_DATABASE_GUARD` | unset / false | Forces the PostgreSQL safety guard that refuses non-local test database URLs outside normal `cargo test` execution. |
| `FERROTUNE_ALLOW_NONLOCAL_TEST_DATABASE` | unset / false | Bypasses the non-local PostgreSQL test database guard when this is intentionally required. |

## Examples

SQLite with an explicit data directory:

```bash
FERROTUNE_DATA_DIR=/var/lib/ferrotune \
  ferrotune serve
```

SQLite with an explicit database URL:

```bash
FERROTUNE_DATABASE_URL="sqlite:///var/lib/ferrotune/ferrotune.db" \
  ferrotune serve
```

PostgreSQL:

```bash
FERROTUNE_DATABASE_URL="postgres://ferrotune:ferrotune@localhost:5432/ferrotune" \
  ferrotune serve
```

Ferrotune needs PostgreSQL 14 or newer. Search uses the `pg_trgm` and `unaccent`
extensions, which ship with PostgreSQL and which Ferrotune enables itself when its
role owns the database. Official Docker images include them; some Linux
distributions package them separately as `postgresql-contrib`. If the role doesn't
own the database, enable them once as a superuser:

```sql
CREATE EXTENSION IF NOT EXISTS pg_trgm;
CREATE EXTENSION IF NOT EXISTS unaccent;
```

PostgreSQL with an explicit CORS allowlist:

```bash
FERROTUNE_DATABASE_URL="postgres://ferrotune:ferrotune@localhost:5432/ferrotune" \
FERROTUNE_CORS_ALLOWED_ORIGINS="https://music.example.com,https://admin.example.com" \
  ferrotune serve
```

## Notes

- Ferrotune logs through `tracing_subscriber`, so the standard `RUST_LOG` environment variable can be used if you want to override the default log filter.
- If `FERROTUNE_DATA_DIR` is set and `FERROTUNE_DATABASE_URL` is unset, Ferrotune uses SQLite at `$FERROTUNE_DATA_DIR/ferrotune.db`.
- The default transcode cache path is derived from the system temporary directory, which usually means something like `$TMPDIR/ferrotune/transcodes` on Unix-like systems.