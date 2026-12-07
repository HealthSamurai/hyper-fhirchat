# fhirchat service — read-only access to a chat.fhir.org and HL7 FHIR JIRA mirror

A small Bun HTTP service that serves a mirror of the **public** FHIR community Zulip
([chat.fhir.org](https://chat.fhir.org), since 2016) and of the public HL7 JIRA project "FHIR Specification
Feedback" (`FHIR-*` issues with comments, since 2015) to callers admitted by a trusted gateway. There are no
passwords for callers: identity comes only from a signed `X-Hn-Assertion` header. The `fhirchat` Hyper plugin
in the parent directory is its client.

## Layout

| | |
|---|---|
| `server.ts` | the service (Bun, no dependencies) |
| `sync.sh` | hourly copy from the loader database into the service database |
| `sql/01_schema.sql` | extension `pg_trgm`, schema `fhir` (mirror) and `fhirchat` (query log, sync history) in the service database |
| `sql/03_jira.sql` | JIRA tables (`fhir.jira_*`); `sync.sh` applies it once, when the loader has JIRA and the copy does not yet |
| `sql/04_jira_paths.sql` | 1.2.1 upgrade: search vectors that split FHIRPath calls and paths; `sync.sh` applies it once |
| `sql/02_roles.sql` | read-only role `fhir_reader`; run with `psql "$URL" -v pw="<password>" -f sql/02_roles.sql` |
| `smoke.ts` | end-to-end test: starts the server with its own test JWKS and runs 60+ checks |
| `devhub.ts` | local gateway emulator that signs assertions, for manual testing |
| `examples/*.yaml` | hyperd units for the service and the hourly sync |

## Data flow

The `fhir` Hyper plugin loads chat.fhir.org and HL7 FHIR JIRA into schema `fhir` of its own database every hour
(`fhir.refresh`, `fhir.jiraRefresh`). `sync.sh` copies
that schema into a **separate** database the service reads, so heavy queries never hit the working database:
messages incrementally by `zulip_id`, other tables by upsert plus deletion of vanished rows; JIRA issues and
their comments by `synced_at`, issue links and chat links rebuilt whole. A JIRA comment deleted in JIRA stays in the copy (comments are
upserted, never deleted); issues are never deleted in that project, they are closed. Topic embeddings
are not copied; the copy has full-text (GIN) and trigram indexes instead. A full run takes about a minute.

## Configuration

All settings come from the environment (the example units read them from `~/.config/fhirchat.env`, mode 0600 —
it holds database URLs, never print or commit it):

| variable | |
|---|---|
| `FHIRCHAT_AUDIENCE` | **required** — the `aud` an assertion must carry for this service |
| `FHIRCHAT_ISSUER` | **required** — issuer origin; its `/.well-known/openid-configuration` gives the JWKS |
| `FHIRCHAT_JWKS_URI` | optional JWKS address instead of discovery |
| `FHIRCHAT_URL` | database URL of the `fhir_reader` role |
| `FHIRCHAT_HOST`, `FHIRCHAT_PORT` | listen address, default `127.0.0.1:8787` |
| `FHIRCHAT_MAX_ROWS` | row cap of `/sql`, default 2000 |
| `SRC_URL`, `DST_URL` | for `sync.sh`: loader database and service database (admin) |

The service refuses to start without `FHIRCHAT_AUDIENCE` and `FHIRCHAT_ISSUER`.

## Data access

Queries run as role `fhir_reader`: `CONNECT` only on the service database, `USAGE` + `SELECT` only on schema
`fhir`, `default_transaction_read_only=on`, `statement_timeout=30s`, `lock_timeout=5s`,
`idle_in_transaction_session_timeout=15s`, `CONNECTION LIMIT 8`, `temp_file_limit=512MB`. Schema `fhirchat`
(logs, sync history) is closed to it. Keep the role password in a secret store, not in files.

## Endpoints

- `GET /health` — the only one without identity: liveness and time of the last sync.
- `GET /` — description of the service and its limits.
- `GET|POST /stats` — size, freshness, table layout, row limits and known pitfalls (`notes`).
- `GET|POST /streams` — channels with their size: `name`, `slug`, topic and message counts; `q?`, `limit?`.
- `GET|POST /search` — `q` (websearch syntax), `scope=messages|topics`, `stream?`, `sender?`, `days?`, `limit?` (≤200).
- `GET|POST /hot` — `days?`, `limit?`, `minMessages?`, `stream?`.
- `GET|POST /thread` — `topicId`, or `stream` + `topic`; `limit?` (≤2000).
- `GET|POST /message` — `messageId`: one message, full text and permalink.
- `GET|POST /person` — `person` (email or name): an author's activity by channel.
- `POST /sql` — `{ sql, limit? }`: exactly one `SELECT`/`WITH`; 1000 rows unless `limit` (max 2000), `truncated` says when cut.
- `GET|POST /jira/search` — `q`, `specification?`, `workGroup?`, `status?`, `days?`, `limit?` (≤200): issues whose title holds every term first.
- `GET|POST /jira/issue` — `key`: all fields, comments, linked and similar issues, chat topics that mention it (people first, bot channels last).
- `GET|POST /jira/list` — `specification?`, `workGroup?`, `status?`, `resolution?`, `type?`, `reporter?`, `days?`, `groupBy?`, `limit?` (≤1000).
- `POST /mcp` — JSON-RPC MCP: `fhir_search`, `fhir_hot`, `fhir_thread`, `fhir_stats`, `fhir_sql`, `fhir_streams`, `fhir_message`, `fhir_person`, `jira_search`, `jira_issue`, `jira_list`.

A channel is stored by name with spaces (`bulk data`) and appears in URLs as a slug (`bulk-data`); both are
accepted. An unknown channel or person is a 404 with the closest matches, never a silent empty answer.

`/sql` is guarded twice: a text check (one statement, only SELECT/WITH, no system keywords or catalogs —
`information_schema`, `pg_catalog`, `current_user`, `version()`) and, above all, the role's privileges. Inserts,
updates, DDL, grants, `set role`, `copy … program` and `pg_read_file` are refused; other schemas are invisible.

## Identity and audit

`X-Hn-Assertion` is verified as RS256/ES256 against the issuer's JWKS, with `iss`, `aud`, `exp` (5 s skew) and a
lifetime of at most 120 s. Bare `X-Hn-User` / `X-Hn-*` headers are ignored. Every request is written to
`fhirchat.query_log` (subject, email, name, device, endpoint, SQL, rows, ms, error, IP, user agent):

```sql
select at, email, endpoint, rows, ms, ok, left(coalesce(sql,''),80) from fhirchat.query_log order by at desc limit 50;
```

## Operation

```
bun server.ts                          # run (needs the variables above)
bun smoke.ts                           # full local test; FHIRCHAT_ENV_FILE points at the env file
AUD=<audience> bun devhub.ts           # local gateway emulator
SRC_URL=... DST_URL=... bash sync.sh   # one sync by hand
```

With hyperd: copy `examples/*.yaml` to `~/.hyper/units/`, set `cwd` to this directory, then
`hyperd.reload({})`, `hyperd.status({})`, `hyperd.logs({ name: "fhirchat" })`.

The service listens on localhost only. Publishing it to other people is a separate, deliberate step of your
gateway; the MCP address is then `<published origin>/mcp`.
