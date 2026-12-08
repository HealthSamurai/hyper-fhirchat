---
name: fhirchat
description: "Search, read and query a shared read-only mirror of the public FHIR community chat (chat.fhir.org) and of HL7 FHIR JIRA (FHIR-* issues): message, topic and issue search, whole discussions, issues with comments and the chat topics that mention them, author activity and read-only SQL."
---

# FHIR community chat and JIRA (shared, read-only)

A client for a `fhirchat` service (set its address in `fhirchat.baseUrl`). The service holds a mirror of the
**public** Zulip at [chat.fhir.org](https://chat.fhir.org) — every channel, topic and message since July 2016
(~634 000 messages, ~53 000 topics, 385 channels, ~8 400 people) — and it is read-only: nothing here writes
to the chat or to the mirror.

Use it to answer "what did the FHIR community decide / run into / recommend about X", with a permalink to the
original post.

## Start here

```ts
await ctx.fns.fhirchat.stats({});                                   // size, freshness, layout, row limits
await ctx.fns.fhirchat.streams({ query: "bulk" });                  // channel names (needed for `stream`)
await ctx.fns.fhirchat.search({ query: "bulk export ndjson" });     // matching posts
await ctx.fns.fhirchat.search({ query: "bulk export", scope: "topics" });  // matching threads
await ctx.fns.fhirchat.topic({ topicId: 25390 });                   // one whole discussion
await ctx.fns.fhirchat.post({ messageId: 217745936 });              // one post, full text + permalink
await ctx.fns.fhirchat.author({ person: "Josh Mandel" });           // how much and where someone writes
await ctx.fns.fhirchat.hot({ days: 7, minMessages: 5 });            // what is live now
await ctx.fns.fhirchat.sql({ sql: "select ...", limit: 2000 });     // counts, rankings, time series
await ctx.fns.fhirchat.health({});                                  // is the service reachable at all
```

## HL7 FHIR JIRA

The same service mirrors the HL7 JIRA project "FHIR Specification Feedback" — every `FHIR-*` change request,
technical correction and question on the FHIR core spec and IGs since 2015, with comments, ballot fields
(specification, work group, resolution and its description, vote) — refreshed hourly. Use it to answer "was this
already raised / what did the work group decide / why", then follow the issue into the chat.

```ts
await ctx.fns.fhirchat.jiraSearch({ query: "additional bindings" });                          // issues, best title match first
await ctx.fns.fhirchat.jiraSearch({ query: "must support", specification: "US Core", status: "Triaged" });
await ctx.fns.fhirchat.jiraIssue({ key: "FHIR-48479" });     // fields, comments, linked + similar issues, chat topics
await ctx.fns.fhirchat.jiraList({ workGroup: "Terminology", days: 30 });                     // recent, newest first
await ctx.fns.fhirchat.jiraList({ groupBy: "work_group" });                                  // counts per work group
```

`jiraIssue(...).discussions` lists the chat topics that mention the key (`FHIR-12345` or a jira.hl7.org link),
conversations between people first and github/CI bot channels last; read one with
`fhirchat.topic({ topicId })`. In the other direction, `fhirchat.search({ query: "FHIR-45719" })` finds the posts
that cite an issue. FHIRPath calls and element paths are split at `.`, `()` and `[]`, so `Patient.name.hasValue()`, `hasValue()` and
`hasValue` find the same issues (version numbers split too: `R4.0.1` matches `R4 0 1`); a spec name belongs in `specification` ("FHIRPath", "US Core"), not in the query.
Statuses: Submitted → Triaged → Waiting for Input → Resolved - change required / Resolved - No
Change → Applied → Published (plus Duplicate, Deferred). An unknown key is an error that says the issue is not
mirrored, never an empty record.

The usual path is `search` → `topic`, or `search` → `post` when one message is the answer. Looking for "the
thread about X"? Use `scope: "topics"` first: it ranks whole threads by the messages matching inside them
plus their title, so it never finds less than `scope: "messages"` would. Each hit reports `matchedMessages`
and `matchedIn` (`title`, `messages` or `both`) — a hit found by its title alone is labelled, not puzzling.
A handful of github/CI channels are written almost entirely by one bot (`fhircast-github`,
`test.fhir.org/internal`); they are flagged `machineFeed` and ranked below real discussions, so a thread
between people wins over a machine log of the same words.

`search` uses PostgreSQL websearch syntax: bare words are ANDed, `"quoted phrase"` is exact, `OR` and
`-word` work. Narrow with `stream`, `sender` or `days`.

**A person is never guessed, but one person is never split.** `sender` and `person` take an email or a full
name, and the two ambiguities are handled differently. Several addresses under the *same* name are one human
— 339 names in the chat have more than one, and one person may write from five — so they are summed, and
`accounts`/`emails` say what the total covers. Several *different* people matching the text (`Josh` matches
19) are refused with the candidates and their message counts, because quoting the wrong person's numbers is
worse than an error. An exact email always wins and answers for that address alone.

`hot` measures activity **inside its window**: `recentMessages` counts only messages newer than `days`, and a
mirror with no recent traffic returns little or nothing. It is "what moved lately", not "what is big".

## Pages on the canvas

Three `@view` pages show the same data to a person — open them with `canvas.show({ args: { fn, params } })` or link
them as `/rpc/<fn>?<json>`:

- `fhirchat.searchPage({ q })` — one field, chat topics and JIRA issues side by side; a key like `FHIR-53811`
  opens that issue. No `q`: the empty form.
- `fhirchat.issuePage({ key })` — status, resolution and vote, the decision, description, comments, linked and
  similar issues, and the chat topics that mention it.
- `fhirchat.topicPage({ topicId, limit? })` — the whole discussion with authors, dates and permalinks.

Every `FHIR-12345` and every `jira.hl7.org/browse/…` link inside a page opens the issue page; chat topics open
the topic page, so a person can walk between the chat and JIRA without leaving the canvas.

## Channel names are not their slugs

A channel is stored under its real name, which can hold spaces and slashes — `bulk data`,
`smart/health-cards` — while a chat URL carries an encoded slug: `bulk-data`, `smart%2Fhealth-cards`. 52 of
the 385 channels have a slash. All three forms resolve (name, slug, all-dashes), so whatever
`fhirchat.streams` shows can be passed straight back as `stream`. An unknown channel is an **error with the
closest matches**, never a silent empty answer. The same holds for `sender` and for `fhirchat.author`.

## Field names

One shape everywhere: `topicId`, `stream`, `topic`, `messageId`, `sender`, `senderEmail`, `at` (ISO 8601),
`url` (permalink to the post for a message, to the topic for a topic) and `topicUrl`. Counts travel under
`messageCount` (whole topic) and `participants`; `fhirchat.topic` adds `returned`, which is below
`messageCount` when `limit` cut a long discussion. A message hit adds `excerpt` (first 600 characters) and
`rank`, a topic hit adds `matchedMessages`; `fhirchat.post` returns the full `text` plus the original
`markdown`, and `fhirchat.author` adds `accounts` and `emails`. Full field lists are in the types: `types.fhirchat.Hit`, `TopicHit`, `Discussion`, `ChatMessage`,
`Channel`, `Profile`, `HotTopic`, `MirrorStats` — after updating this plugin run
`ctx.fns.procs.dev.genTypes({})` so the editor and `eval` typecheck know the new fields.

`subject`, `summary`, `keywords` and `status` on a topic are a curation layer that covers about 7% of topics
(3 762 of 52 942). Expect `null` and do not build logic on them.

## SQL

`fhirchat.sql` runs one `SELECT`/`WITH` over schema `fhir`. Call `fhirchat.stats` first — its `schema` field
lists the tables and columns:

- `fhir.zulip_streams` — channels: `id`, `name`, `zulip_stream_id`
- `fhir.zulip_topics` — topics: `id`, `stream_id`, `topic`, `message_count`, `participant_count`, `first_message_at`, `last_message_at`, `subject`, `summary`, `keywords`
- `fhir.zulip_messages` — messages: `zulip_id`, `stream_id`, `topic_id`, `sender_email`, `sender_full_name`, `content` (Markdown), `content_text`, `timestamp` (epoch seconds)
- `fhir.zulip_participants` — people: `id`, `sender_email`, `sender_full_name`
- `fhir.zulip_topic_participants` — who wrote in which topic: `topic_id`, `participant_id`, `message_count`, `last_message_at`
- `fhir.jira_issues` — JIRA issues: `key`, `title`, `description`, `type`, `status`, `resolution`, `specification`, `work_group`, `resolution_description`, `vote`, `vote_date`, `related_artifacts`, `related_pages`, `raised_in_version`, `applied_for_version`, `reporter`, `created_at`, `updated_at`, `resolved_at`, `comment_count`, `tsv` (full text)
- `fhir.jira_comments` — `id`, `issue_key`, `author`, `created_at`, `body`, `tsv`
- `fhir.jira_issue_links` — `issue_key`, `related_key`, `kind` (related | duplicate | duplicate_voted)
- `fhir.jira_chat_links` — issue mentioned in chat: `issue_key`, `message_id` (= zulip_messages.zulip_id), `topic_id`

Times are epoch seconds: `to_timestamp("timestamp")`, and for a window
`"timestamp" >= extract(epoch from now() - interval '30 days')`.

```ts
await ctx.fns.fhirchat.sql({ sql: `
  select s.name stream, count(*) messages
    from fhir.zulip_messages m join fhir.zulip_streams s on s.id = m.stream_id
   where m."timestamp" >= extract(epoch from now() - interval '90 days')
   group by 1 order by 2 desc`, limit: 50 });
```

**Row limit.** Without `limit` the service returns its own default of **1000** rows, and `truncated: true`
says the cap cut the answer. The maximum is **2000** (`stats().rows` reports both). Pass `limit` explicitly
and check `truncated`, or aggregate in SQL instead of paging rows.

**Scope.** Only schema `fhir` is queryable. Catalogue access (`information_schema`, `pg_catalog`,
`current_user`, `version()`) is refused — use `fhirchat.stats` for the layout. Anything that writes
(`insert`, `update`, `create`, `set role`, `copy to program`, a second statement) is refused too, both by the
request guard and by the privileges of the role the service uses. `fhirchat.request` is not a way around
this: the service applies the same rules to every endpoint.

## Access and privacy

- No passwords, no API keys. Identity comes from the signed `X-Hn-Assertion` the hypermesh hub adds to each
  request; the service trusts nothing else. Nothing to configure when calling it over hypermesh.
- Setting `fhirchat.baseUrl` holds the service origin (required, no default; env `FHIRCHAT_BASE_URL`). Without it
  every call fails with an error that names the setting.
  A local or test deployment listens on its own port — `fhirchat.health({})` reports the origin in use.
- Setting `fhirchat.assertion` is only for a direct call that bypasses the hub. Never store a long-lived
  token there.
- A `401`/`403` means the hub did not vouch for this request — not that the data is missing.
  `fhirchat.health` is the probe that needs no identity.
- Every request is logged on the service side with the caller's identity and the SQL. The mirrored chat is
  public, but it is written by named people: quote with the permalink and do not present it as private data.

## Also on this Hyper

The `fhir` plugin owns the mirror itself (chat and JIRA sync, digests) and queries the local database directly. Use
`fhirchat` when the data should come from the shared service; use `fhir` only in the env that owns the mirror.

## MCP

The same service speaks MCP at `POST <baseUrl>/mcp` for Claude Desktop and Cursor. The tools are the same
capabilities under the names an MCP client sees: `fhir_search` = `search`, `fhir_hot` = `hot`,
`fhir_thread` = `topic`, `fhir_message` = `post`, `fhir_person` = `author`, `fhir_streams` = `streams`,
`fhir_stats` = `stats`, `fhir_sql` = `sql`, `jira_search` = `jiraSearch`, `jira_issue` = `jiraIssue`,
`jira_list` = `jiraList`. That endpoint is for external clients; from Hyper call the
functions above.
