/**
 * fhirchat — read-only HTTP service over the local mirror of chat.fhir.org (Zulip).
 *
 * Identity comes ONLY from the signed X-Hn-Assertion header (hypermesh portal trust):
 * RS256/ES256 JWT from the control plane, aud = FHIRCHAT_AUDIENCE, lifetime <= 120 s.
 * Bare X-Hn-* headers are never trusted. Every request is logged with the caller.
 *
 * Endpoints: GET /health, POST /sql, GET|POST /search /hot /thread /stats, POST /mcp (JSON-RPC).
 * Queries run as role fhir_reader (SELECT on schema fhir only, read-only tx, statement_timeout).
 */
import { SQL } from "bun";

/** Reads a setting the service cannot guess; stops at start-up with a clear message when it is missing. */
function required(name: string): string {
    const v = String(process.env[name] ?? "").trim();
    if (!v) { console.error(`fhirchat: environment variable ${name} is required (see README.md, "Configuration")`); process.exit(1); }
    return v;
}

const PORT = Number(process.env.FHIRCHAT_PORT ?? 8787);
const HOST = process.env.FHIRCHAT_HOST ?? "127.0.0.1";
const AUDIENCE = required("FHIRCHAT_AUDIENCE");
const ISSUER = required("FHIRCHAT_ISSUER").replace(/\/+$/, "");
const READER_URL = must("FHIRCHAT_READER_URL");
const ADMIN_URL = must("FHIRCHAT_ADMIN_URL");
const MAX_ROWS = Number(process.env.FHIRCHAT_MAX_ROWS ?? 2000);
const PUBLIC_HEALTH = true;

function must(k: string): string {
    const v = process.env[k];
    if (!v) throw new Error(`${k} is required`);
    return v;
}

const reader = new SQL({ url: READER_URL, max: 6, idleTimeout: 30, connectionTimeout: 10 });
const admin = new SQL({ url: ADMIN_URL, max: 2, idleTimeout: 30, connectionTimeout: 10 });

// ---------------------------------------------------------------- identity

type Identity = { sub: string; email: string; name: string; device: string | null };

const jwksCache = new Map<string, Map<string, CryptoKey>>();
let discovery: { at: number; jwksUri: string } | null = null;
const verified = new Map<string, { id: Identity; exp: number }>();

async function jwksUri(): Promise<string> {
    if (process.env.FHIRCHAT_JWKS_URI) return process.env.FHIRCHAT_JWKS_URI;
    if (discovery && Date.now() - discovery.at < 10 * 60_000) return discovery.jwksUri;
    const res = await fetch(`${ISSUER}/.well-known/openid-configuration`);
    if (!res.ok) throw new Error("issuer discovery failed");
    const doc: any = await res.json();
    if (String(doc.issuer ?? "").replace(/\/+$/, "") !== ISSUER || !doc.jwks_uri) throw new Error("invalid discovery document");
    discovery = { at: Date.now(), jwksUri: String(doc.jwks_uri) };
    return discovery.jwksUri;
}

async function keyFor(kid: string, alg: string): Promise<CryptoKey> {
    const uri = await jwksUri();
    let keys = jwksCache.get(uri);
    if (!keys?.has(kid)) {
        const res = await fetch(uri);
        if (!res.ok) throw new Error("cannot fetch signing keys");
        const set: any = await res.json();
        keys = new Map();
        for (const jwk of set.keys ?? []) {
            if (!jwk.kid) continue;
            if (jwk.kty === "RSA") keys.set(jwk.kid, await crypto.subtle.importKey("jwk", jwk, { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["verify"]));
            else if (jwk.kty === "EC" && jwk.crv === "P-256") keys.set(jwk.kid, await crypto.subtle.importKey("jwk", jwk, { name: "ECDSA", namedCurve: "P-256" }, false, ["verify"]));
        }
        jwksCache.set(uri, keys);
    }
    const key = keys.get(kid);
    if (!key) throw new Error("unknown signing key");
    const want = alg === "ES256" ? "ECDSA" : "RSASSA-PKCS1-v1_5";
    if (key.algorithm.name !== want) throw new Error("key does not match token algorithm");
    return key;
}

/** Verifies the portal assertion and returns who the hub vouches for, or throws. */
async function identify(req: Request): Promise<Identity> {
    const assertion = req.headers.get("x-hn-assertion")?.trim();
    if (!assertion) throw new HttpError(401, "X-Hn-Assertion required");
    const nowSec = Math.floor(Date.now() / 1000);
    const hit = verified.get(assertion);
    if (hit && hit.exp >= nowSec) return hit.id;

    const parts = assertion.split(".");
    if (parts.length !== 3) throw new HttpError(401, "malformed assertion");
    let header: any, claims: any;
    try {
        header = JSON.parse(Buffer.from(parts[0]!, "base64url").toString());
        claims = JSON.parse(Buffer.from(parts[1]!, "base64url").toString());
    } catch { throw new HttpError(401, "malformed assertion"); }
    if ((header.alg !== "RS256" && header.alg !== "ES256") || !header.kid) throw new HttpError(401, "unexpected assertion algorithm");

    let key: CryptoKey;
    try { key = await keyFor(String(header.kid), header.alg); } catch (e) { throw new HttpError(401, String((e as Error).message)); }
    const algorithm = header.alg === "ES256" ? { name: "ECDSA", hash: "SHA-256" } : { name: "RSASSA-PKCS1-v1_5" };
    const ok = await crypto.subtle.verify(algorithm, key, Buffer.from(parts[2]!, "base64url"), new TextEncoder().encode(`${parts[0]}.${parts[1]}`));
    if (!ok) throw new HttpError(401, "bad assertion signature");

    const iss = String(claims.iss ?? "").replace(/\/+$/, "");
    if (iss !== ISSUER) throw new HttpError(401, "wrong assertion issuer");
    const aud = Array.isArray(claims.aud) ? claims.aud.map(String) : [String(claims.aud ?? "")];
    if (!aud.includes(AUDIENCE)) throw new HttpError(403, "assertion is not for this service");
    const exp = Number(claims.exp ?? 0);
    if (!exp || exp < nowSec - 5) throw new HttpError(401, "assertion expired");
    if (exp > nowSec + 120 + 5) throw new HttpError(401, "assertion lifetime too long");
    const email = String(claims.email ?? "").toLowerCase();
    if (!claims.sub) throw new HttpError(401, "assertion has no subject");

    const id: Identity = {
        sub: String(claims.sub),
        email,
        name: String(claims.name ?? email.split("@")[0] ?? claims.sub),
        device: typeof claims.hn_device === "string" ? claims.hn_device : null,
    };
    for (const [k, v] of verified) if (v.exp < nowSec) verified.delete(k);
    verified.set(assertion, { id, exp });
    return id;
}

class HttpError extends Error {
    constructor(public status: number, message: string) { super(message); }
}

// ---------------------------------------------------------------- sql guard

const FORBIDDEN = /\b(insert|update|delete|truncate|drop|alter|create|grant|revoke|copy|vacuum|analyze|reindex|cluster|comment|refresh|call|do|set|reset|begin|commit|rollback|savepoint|listen|notify|lock|prepare|execute|deallocate|discard|explain|import|security|dblink|lo_import|lo_export|pg_read_file|pg_read_binary_file|pg_ls_dir|pg_sleep|pg_terminate_backend|pg_cancel_backend|pg_reload_conf|pg_stat_file|pg_logical|copy_from_program)\b/i;

// The documented promise is "schema fhir only". Postgres lets any role read its catalogues, which leaks
// nothing of this mirror but makes the service wider than its own description — so the guard closes it.
const CATALOG = /\b(information_schema|pg_catalog|pg_class|pg_namespace|pg_roles|pg_user|pg_shadow|pg_authid|pg_stat_\w+|pg_settings|current_setting|current_user|session_user|current_database|version)\b/i;

/** Strips comments and checks the text is one plain SELECT/WITH. Privileges are the real guard. */
function guardSql(raw: string): string {
    let q = String(raw ?? "").trim();
    if (!q) throw new HttpError(400, "sql is empty");
    if (q.length > 20_000) throw new HttpError(400, "sql is too long");
    // remove string literals and comments for the checks only
    const stripped = q
        .replace(/'(?:[^']|'')*'/g, "''")
        .replace(/\$\$[\s\S]*?\$\$/g, "''")
        .replace(/--[^\n]*/g, " ")
        .replace(/\/\*[\s\S]*?\*\//g, " ");
    if (/;\s*\S/.test(stripped)) throw new HttpError(400, "only one statement is allowed");
    if (!/^\s*(select|with)\b/i.test(stripped)) throw new HttpError(400, "only SELECT or WITH is allowed");
    const bad = stripped.match(FORBIDDEN);
    if (bad) throw new HttpError(400, `statement keyword not allowed here: ${bad[0]}`);
    const cat = stripped.match(CATALOG);
    if (cat) throw new HttpError(400, `only schema fhir can be queried here, not ${cat[0]} — call /stats for the table and column layout`);
    return q.replace(/;\s*$/, "");
}

const DEFAULT_ROWS = 1000;

async function runReadOnly(sql: string, limit: number): Promise<{ rows: any[]; truncated: boolean; limit: number }> {
    const n = Math.max(1, Math.min(MAX_ROWS, limit || DEFAULT_ROWS));
    const wrapped = `select * from (${sql}) as _fhirchat limit ${n + 1}`;
    const rows: any[] = await reader.unsafe(wrapped);
    const truncated = rows.length > n;
    return { rows: truncated ? rows.slice(0, n) : rows, truncated, limit: n };
}

// ---------------------------------------------------------------- audit

async function audit(e: {
    id: Identity | null; endpoint: string; sql?: string; params?: any; rows?: number;
    ms: number; ok: boolean; error?: string; ip?: string; ua?: string;
}): Promise<void> {
    try {
        await admin`insert into fhirchat.query_log (subject,email,name,device,endpoint,sql,params,rows,ms,ok,error,ip,user_agent)
      values (${e.id?.sub ?? null},${e.id?.email ?? null},${e.id?.name ?? null},${e.id?.device ?? null},${e.endpoint},
              ${e.sql ?? null},${JSON.stringify(e.params ?? null)}::jsonb,${e.rows ?? null},${Math.round(e.ms)},${e.ok},
              ${e.error ?? null},${e.ip ?? null},${e.ua ?? null})`;
    } catch (err) {
        console.error("audit failed:", (err as Error).message);
    }
}

// ---------------------------------------------------------------- queries

const STREAM_BASE = "https://chat.fhir.org/#narrow/stream/";
const slug = (s: string) => encodeURIComponent(s).replace(/%20/g, "-");
function topicUrl(stream: string, topic: string): string {
    return `${STREAM_BASE}${slug(stream)}/topic/${slug(topic)}`;
}
/** Zulip permalink to one message inside its topic, so a quote can point at the exact post. */
function messageUrl(stream: string, topic: string, id: number): string {
    return `${topicUrl(stream, topic)}/near/${id}`;
}

/**
 * Resolves a channel the caller named to the exact stored name, or refuses with the near misses.
 *
 * A channel is stored under its real name (`bulk data`, `smart/health-cards`) while a chat URL carries an
 * encoded slug (`bulk-data`, `smart%2Fhealth-cards`). Every form a caller can plausibly hold is accepted —
 * the stored name, the slug this service hands out in /streams, a percent-decoded slug and the all-dashes
 * form — so the name that comes out of /streams always goes back into a filter.
 */
async function resolveStream(given: string | undefined | null): Promise<string | null> {
    const raw = String(given ?? "").trim();
    if (!raw) return null;
    let decoded = raw;
    try { decoded = decodeURIComponent(raw); } catch { /* a stray % is not an encoding; match the text as given */ }
    // The all-dashes form a caller may type by hand ('smart-health-cards'), compared against the same
    // flattening of the stored name, so it cannot collide with a real name that contains a dash.
    const dashed = decoded.replace(/[ /]/g, "-").toLowerCase();
    const rows: any[] = await reader`
    select name from fhir.zulip_streams
     where lower(name) = lower(${raw})
        or lower(name) = lower(${decoded})
        or lower(replace(replace(name, ' ', '-'), '/', '-')) = ${dashed}
     order by length(name) limit 1`;
    if (rows.length) return String(rows[0].name);
    const near: any[] = await reader`
    select name from fhir.zulip_streams
     order by similarity(lower(name), lower(${decoded})) desc limit 5`;
    const hint = near.map((r) => `'${r.name}'`).join(", ");
    throw new HttpError(404, `unknown channel '${raw}'; closest names are ${hint} — GET /streams lists them all`);
}

/** Lists the mirrored channels with their size, so a caller never has to guess a channel name. */
async function qStreams(a: { q?: string; limit?: number }) {
    const limit = Math.max(1, Math.min(500, Number(a.limit ?? 100)));
    const q = String(a.q ?? "").trim() || null;
    const rows: any[] = await reader`
    select s.name, count(distinct t.id)::int topics, coalesce(sum(t.message_count), 0)::bigint messages,
           to_timestamp(max(t.last_message_at)) latest
      from fhir.zulip_streams s
      left join fhir.zulip_topics t on t.stream_id = s.id
     where (${q}::text is null or s.name ilike '%' || ${q} || '%')
     group by s.name order by messages desc limit ${limit}`;
    return rows.map((r) => ({
        stream: r.name, slug: slug(r.name), topics: Number(r.topics), messages: Number(r.messages),
        latest: r.latest ? new Date(r.latest).toISOString() : null,
        url: `${STREAM_BASE}${slug(r.name)}`,
    }));
}

/** Reads one message by its Zulip id, with the topic it belongs to and a permalink to the post. */
async function qMessage(a: { messageId?: number }) {
    const id = Number(a.messageId ?? 0);
    if (!id) throw new HttpError(400, "messageId is required");
    const rows: any[] = await reader`
    select m.zulip_id, m.sender_full_name, m.sender_email, m.timestamp, m.content_text, m.content,
           t.id topic_id, t.topic, s.name stream
      from fhir.zulip_messages m
      join fhir.zulip_topics t on t.id = m.topic_id
      join fhir.zulip_streams s on s.id = t.stream_id
     where m.zulip_id = ${id}`;
    if (!rows.length) throw new HttpError(404, "message not found");
    const m = rows[0];
    return {
        messageId: Number(m.zulip_id), topicId: Number(m.topic_id), stream: m.stream, topic: m.topic,
        sender: m.sender_full_name, senderEmail: m.sender_email,
        at: new Date(Number(m.timestamp) * 1000).toISOString(),
        text: m.content_text, markdown: m.content,
        url: messageUrl(m.stream, m.topic, Number(m.zulip_id)),
        topicUrl: topicUrl(m.stream, m.topic),
    };
}

/** Sums up one author: how much they wrote, where, and over which period. */
/**
 * Resolves one author of the chat, or refuses with the candidates.
 *
 * Two different ambiguities hide behind a name. Several accounts under the *same* full name are one human
 * with several addresses — one person may write from five — and are merged, because otherwise their activity
 * could not be obtained at all: by name an error, by each address a fifth of the truth. Several *different*
 * names matching the text ('Josh' is both a person with four messages and the prefix of Josh Mandel with
 * sixteen thousand) are different people, and picking one silently would make a caller quote the wrong
 * person's statistics, so that is refused with the candidates and their volume. An exact email always wins.
 */
async function resolvePerson(who: string): Promise<{ emails: string[]; name: string; accounts: number }> {
    const cand: any[] = await reader`
    select p.sender_email, p.sender_full_name, count(m.*)::bigint messages,
           (lower(p.sender_email) = lower(${who})) exact_email
      from fhir.zulip_participants p
      left join fhir.zulip_messages m on m.sender_email = p.sender_email
     where lower(p.sender_email) = lower(${who})
        or lower(p.sender_full_name) = lower(${who})
        or p.sender_full_name ilike ${who + " %"}
        or p.sender_full_name ilike ${"% " + who}
     group by 1, 2 order by messages desc limit 40`;

    if (!cand.length) {
        const near: any[] = await reader`
      select sender_full_name, sender_email from fhir.zulip_participants
       order by similarity(lower(sender_full_name), lower(${who})) desc limit 5`;
        throw new HttpError(404, `unknown person '${who}'; closest names are ${near.map((r) => `'${r.sender_full_name}'`).join(", ")}`);
    }

    const exact = cand.find((r) => r.exact_email);
    if (exact) return { emails: [String(exact.sender_email)], name: String(exact.sender_full_name), accounts: 1 };

    const names = [...new Set(cand.map((r) => String(r.sender_full_name)))];
    if (names.length === 1) {
        return { emails: cand.map((r) => String(r.sender_email)), name: names[0]!, accounts: cand.length };
    }

    // Several distinct names: report them as people, folding each one's addresses into a single candidate.
    const byName = new Map<string, number>();
    for (const r of cand) byName.set(String(r.sender_full_name), (byName.get(String(r.sender_full_name)) ?? 0) + Number(r.messages));
    const list = [...byName.entries()].sort((a, b) => b[1] - a[1]).slice(0, 8)
        .map(([n, m]) => `'${n}' ${m} messages`).join(", ");
    throw new HttpError(409, `'${who}' matches ${byName.size} different people in the chat: ${list} — repeat with the full name or the email`);
}

async function qPerson(a: { person?: string; limit?: number }) {
    const who = String(a.person ?? "").trim();
    if (!who) throw new HttpError(400, "person is required (email or full name)");
    const { emails, name, accounts } = await resolvePerson(who);
    const limit = Math.max(1, Math.min(100, Number(a.limit ?? 10)));
    const total: any[] = await reader`
    select count(*)::bigint messages, count(distinct topic_id)::int topics,
           to_timestamp(min(timestamp)) first_at, to_timestamp(max(timestamp)) last_at
      from fhir.zulip_messages where sender_email = any(string_to_array(${emails.join(",")}, ','))`;
    const streams: any[] = await reader`
    select s.name, count(*)::int messages from fhir.zulip_messages m
      join fhir.zulip_streams s on s.id = m.stream_id
     where m.sender_email = any(string_to_array(${emails.join(",")}, ',')) group by 1 order by 2 desc limit ${limit}`;
    const t = total[0];
    return {
        name, email: emails[0],
        // A name is one human even when the chat holds several addresses for them; both are reported so a
        // caller can see the total is a sum and which addresses it came from.
        accounts, emails,
        messages: Number(t.messages), topics: Number(t.topics),
        firstAt: t.first_at ? new Date(t.first_at).toISOString() : null,
        lastAt: t.last_at ? new Date(t.last_at).toISOString() : null,
        streams: streams.map((r) => ({ stream: r.name, messages: Number(r.messages) })),
    };
}

async function qSearch(a: { q: string; stream?: string; days?: number; limit?: number; sender?: string; scope?: string }) {
    const q = String(a.q ?? "").trim();
    if (!q) throw new HttpError(400, "q is required");
    const limit = Math.max(1, Math.min(200, Number(a.limit ?? 20)));
    const days = a.days ? Math.max(1, Math.min(7300, Number(a.days))) : null;
    const stream = await resolveStream(a.stream);
    // An author who wrote nothing matching is a legitimate empty answer; an author who does not exist in the
    // chat at all is a typo, and must say so rather than look like "no such discussion".
    const senderEmails = String(a.sender ?? "").trim() ? (await resolvePerson(String(a.sender).trim())).emails : null;
    const sender = senderEmails ? senderEmails.join(",") : null;
    if (String(a.scope ?? "messages") === "topics") return await qSearchTopics({ q, stream, limit });
    const rows: any[] = await reader`
    with hits as (
      select m.topic_id, m.zulip_id, m.sender_full_name, m.sender_email, m.timestamp, m.content_text,
             ts_rank(to_tsvector('english', m.content_text), websearch_to_tsquery('english', ${q})) rank
        from fhir.zulip_messages m
        join fhir.zulip_streams s on s.id = m.stream_id
       where to_tsvector('english', m.content_text) @@ websearch_to_tsquery('english', ${q})
         and (${stream}::text is null or s.name = ${stream})
         and (${sender}::text is null or m.sender_email = any(string_to_array(${sender}, ',')))
         and (${days}::int is null or m.timestamp >= extract(epoch from now() - (${days}::text || ' days')::interval))
       order by rank desc, m.timestamp desc
       limit ${limit * 3}
    )
    select h.topic_id, t.topic, s.name stream, t.subject, t.summary, t.message_count,
           h.zulip_id, h.sender_full_name, h.sender_email, h.timestamp, left(h.content_text, 600) excerpt, h.rank
      from hits h
      join fhir.zulip_topics t on t.id = h.topic_id
      join fhir.zulip_streams s on s.id = t.stream_id
     order by h.rank desc, h.timestamp desc
     limit ${limit}`;
    return rows.map((r) => ({
        topicId: Number(r.topic_id), stream: r.stream, topic: r.topic, subject: r.subject, summary: r.summary,
        messageCount: Number(r.message_count ?? 0), topicUrl: topicUrl(r.stream, r.topic),
        messageId: Number(r.zulip_id), sender: r.sender_full_name, senderEmail: r.sender_email,
        at: new Date(Number(r.timestamp) * 1000).toISOString(), excerpt: r.excerpt, rank: Number(r.rank),
        url: messageUrl(r.stream, r.topic, Number(r.zulip_id)),
    }));
}

/**
 * Ranks whole topics by the messages that match inside them, with a bonus when the title itself matches.
 *
 * Counting matches inside a topic favours volume, and the mirror holds a few github/CI channels where one
 * bot wrote over 98% of everything (`fhircast-github`, `test.fhir.org/internal`): a bot thread with nine
 * hits would outrank a real discussion between people. Such channels are therefore detected by their own
 * data — a single author holding over 90% of it — and their score is cut to a tenth, which is enough to put
 * them below any real discussion while keeping them findable; the number of distinct humans in a topic also
 * adds to the score. A hit says which channel it came from in `machineFeed`.
 */
async function qSearchTopics(a: { q: string; stream: string | null; limit: number }) {
    const rows: any[] = await reader`
    with msg as (
      select m.topic_id, count(*)::int hits,
             sum(ts_rank(to_tsvector('english', m.content_text), websearch_to_tsquery('english', ${a.q}))) body_rank,
             count(distinct m.sender_email)::int voices
        from fhir.zulip_messages m
       where to_tsvector('english', m.content_text) @@ websearch_to_tsquery('english', ${a.q})
       group by m.topic_id
    ), titled as (
      select t.id topic_id,
             ts_rank(to_tsvector('english', t.topic || ' ' || coalesce(t.subject,'') || ' ' || coalesce(t.summary,'')),
                     websearch_to_tsquery('english', ${a.q})) title_rank
        from fhir.zulip_topics t
       where to_tsvector('english', t.topic || ' ' || coalesce(t.subject,'') || ' ' || coalesce(t.summary,''))
             @@ websearch_to_tsquery('english', ${a.q})
    ), merged as (
      select coalesce(m.topic_id, x.topic_id) topic_id,
             coalesce(m.hits, 0) hits, coalesce(m.body_rank, 0) body_rank,
             coalesce(m.voices, 0) voices, coalesce(x.title_rank, 0) title_rank
        from msg m full join titled x on x.topic_id = m.topic_id
    ), feed as (
      select stream_id from (select stream_id, sender_email, count(*) c from fhir.zulip_messages group by 1, 2) p
       group by stream_id having max(c)::numeric / sum(c) > 0.9
    )
    select g.topic_id, s.name stream, t.topic, t.subject, t.summary, t.message_count, t.participant_count,
           to_timestamp(t.last_message_at) latest, g.hits, g.title_rank,
           (f.stream_id is not null) machine_feed,
           ((g.body_rank + g.title_rank * 10 + least(g.voices, 10) * 0.05)
            * case when f.stream_id is not null then 0.1 else 1 end) rank
      from merged g
      join fhir.zulip_topics t on t.id = g.topic_id
      join fhir.zulip_streams s on s.id = t.stream_id
      left join feed f on f.stream_id = t.stream_id
     where (${a.stream}::text is null or s.name = ${a.stream})
     order by rank desc, t.last_message_at desc nulls last
     limit ${a.limit}`;
    return rows.map((r) => ({
        topicId: Number(r.topic_id), stream: r.stream, topic: r.topic, subject: r.subject, summary: r.summary,
        messageCount: Number(r.message_count ?? 0), participants: Number(r.participant_count ?? 0),
        matchedMessages: Number(r.hits ?? 0),
        // Without this a hit found only by its title looks like a bug: a topic with zero matching messages.
        matchedIn: Number(r.hits ?? 0) > 0 ? (Number(r.title_rank) > 0 ? "both" : "messages") : "title",
        machineFeed: Boolean(r.machine_feed),
        latest: r.latest ? new Date(r.latest).toISOString() : null,
        topicUrl: topicUrl(r.stream, r.topic), url: topicUrl(r.stream, r.topic), rank: Number(r.rank),
    }));
}

async function qHot(a: { days?: number; limit?: number; minMessages?: number; stream?: string }) {
    const days = Math.max(1, Math.min(365, Number(a.days ?? 7)));
    const limit = Math.max(1, Math.min(200, Number(a.limit ?? 20)));
    const minMessages = Math.max(0, Number(a.minMessages ?? 0));
    const stream = await resolveStream(a.stream);
    const rows: any[] = await reader`
    with recent as (
      select topic_id, count(*)::int cnt, count(distinct sender_email)::int participants, max(timestamp) latest
        from fhir.zulip_messages
       where timestamp >= extract(epoch from now() - (${days}::text || ' days')::interval)
       group by topic_id having count(*) >= ${minMessages}
    )
    select t.id topic_id, s.name stream, t.topic, t.subject, t.summary, t.message_count,
           r.cnt, r.participants, r.latest, (r.cnt + r.participants * 2) hot_score
      from recent r
      join fhir.zulip_topics t on t.id = r.topic_id
      join fhir.zulip_streams s on s.id = t.stream_id
     where (${stream}::text is null or s.name = ${stream})
     order by hot_score desc, r.latest desc
     limit ${limit}`;
    return rows.map((r) => ({
        topicId: Number(r.topic_id), stream: r.stream, topic: r.topic, subject: r.subject, summary: r.summary,
        url: topicUrl(r.stream, r.topic), topicUrl: topicUrl(r.stream, r.topic), messageCount: Number(r.message_count ?? 0),
        recentMessages: Number(r.cnt), participants: Number(r.participants),
        latest: new Date(Number(r.latest) * 1000).toISOString(), score: Number(r.hot_score),
    }));
}

async function qThread(a: { topicId?: number; stream?: string; topic?: string; limit?: number }) {
    const limit = Math.max(1, Math.min(2000, Number(a.limit ?? 500)));
    let topicId = Number(a.topicId ?? 0);
    if (!topicId) {
        if (!a.stream || !a.topic) throw new HttpError(400, "topicId, or stream and topic, is required");
        const stream = await resolveStream(a.stream);
        const found: any[] = await reader`select t.id from fhir.zulip_topics t join fhir.zulip_streams s on s.id=t.stream_id
      where s.name = ${stream} and t.topic = ${a.topic} limit 1`;
        if (!found.length) throw new HttpError(404, `no topic '${a.topic}' in channel '${stream}'`);
        topicId = Number(found[0].id);
    }
    const head: any[] = await reader`select t.topic, t.subject, t.summary, t.message_count, s.name stream
    from fhir.zulip_topics t join fhir.zulip_streams s on s.id = t.stream_id where t.id = ${topicId}`;
    if (!head.length) throw new HttpError(404, "topic not found");
    const messages: any[] = await reader`select zulip_id, sender_full_name, sender_email, content_text, timestamp
    from fhir.zulip_messages where topic_id = ${topicId} order by timestamp limit ${limit}`;
    const t = head[0];
    return {
        topicId, stream: t.stream, topic: t.topic, subject: t.subject, summary: t.summary,
        url: topicUrl(t.stream, t.topic), topicUrl: topicUrl(t.stream, t.topic),
        messageCount: Number(t.message_count ?? 0), returned: messages.length,
        messages: messages.map((m) => ({
            messageId: Number(m.zulip_id), sender: m.sender_full_name, senderEmail: m.sender_email,
            at: new Date(Number(m.timestamp) * 1000).toISOString(), text: m.content_text,
            url: messageUrl(t.stream, t.topic, Number(m.zulip_id)),
        })),
    };
}

async function qStats() {
    const r: any[] = await reader`select
      (select count(*)::bigint from fhir.zulip_streams) streams,
      (select count(*)::bigint from fhir.zulip_topics) topics,
      (select count(*)::bigint from fhir.zulip_messages) messages,
      (select count(*)::bigint from fhir.zulip_participants) participants,
      to_timestamp((select min(timestamp) from fhir.zulip_messages)) oldest,
      to_timestamp((select max(timestamp) from fhir.zulip_messages)) latest`;
    const s = r[0];
    const sync: any[] = await admin`select finished_at, ok, rows_new from fhirchat.sync_runs where finished_at is not null order by id desc limit 1`;
    return {
        source: "chat.fhir.org (public Zulip) mirror",
        streams: Number(s.streams), topics: Number(s.topics), messages: Number(s.messages), participants: Number(s.participants),
        oldest: s.oldest, latest: s.latest,
        lastSync: sync[0] ? { at: sync[0].finished_at, ok: sync[0].ok, newMessages: Number(sync[0].rows_new ?? 0) } : null,
        rows: { defaultLimit: DEFAULT_ROWS, maxLimit: MAX_ROWS, note: "/sql returns defaultLimit rows unless limit is given; truncated:true means the cap cut the answer" },
        notes: {
            channels: "pass the `stream` field of /streams as a filter; the name ('bulk data', 'smart/health-cards'), the slug ('bulk-data', 'smart%2Fhealth-cards') and the all-dashes form all resolve, and an unknown one is a 404 with suggestions",
            topicsScope: "scope=topics ranks whole threads by the messages matching inside them plus their title; it never returns less than scope=messages would find. matchedIn says title|messages|both, and machineFeed marks a github/CI channel where one bot wrote over 90% of everything - those are pushed down the ranking",
            people: "sender and person accept an email or a full name. Several accounts under the SAME name are one human and are summed (accounts and emails report how many); several DIFFERENT names matching the text are a 409 listing them, never a silent pick",
            curated: "zulip_topics.subject, summary, keywords and status are a curation layer that covers 3762 of 52942 topics (~7%); expect null and do not build logic on them",
            scope: "only schema fhir is queryable; catalogue tables (information_schema, pg_catalog) are refused",
        },
        schema: {
            "fhir.zulip_streams": "id, name, zulip_stream_id",
            "fhir.zulip_topics": "id, stream_id, topic, message_count, participant_count, first_message_at, last_message_at, subject, summary, keywords, status",
            "fhir.zulip_messages": "zulip_id, stream_id, topic_id, sender_email, sender_full_name, content (markdown), content_text, timestamp (epoch seconds)",
            "fhir.zulip_participants": "id, sender_email, sender_full_name",
            "fhir.zulip_topic_participants": "topic_id, participant_id, message_count, last_message_at",
        },
    };
}

async function qSql(a: { sql?: string; limit?: number }) {
    const sql = guardSql(String(a.sql ?? ""));
    const { rows, truncated, limit } = await runReadOnly(sql, Number(a.limit ?? DEFAULT_ROWS));
    return { rowCount: rows.length, truncated, limit, rows, sql };
}

// ---------------------------------------------------------------- mcp

const TOOLS = [
    {
        name: "fhir_search", description: "Full-text search of chat.fhir.org messages (FHIR community Zulip, 2016-now). Returns matching messages with topic and link.",
        inputSchema: { type: "object", properties: {
            q: { type: "string", description: "Search text (websearch syntax: quotes, OR, -word)." },
            stream: { type: "string", description: "Restrict to one channel; the name ('bulk data') or its URL slug ('bulk-data'). Unknown names are refused with suggestions." },
            sender: { type: "string", description: "Restrict to an author (email or full name)." },
            days: { type: "integer", description: "Only messages from the last N days." },
            scope: { type: "string", enum: ["messages", "topics"], description: "Search message text (default) or topic titles.", default: "messages" },
            limit: { type: "integer", description: "Max results, 1-200.", default: 20 },
        }, required: ["q"] },
    },
    {
        name: "fhir_hot", description: "Most active FHIR chat topics in a recent window, ranked by messages and participants within that window. recentMessages counts only messages inside the window; a quiet mirror returns little or nothing.",
        inputSchema: { type: "object", properties: {
            days: { type: "integer", description: "Window length in days, counted back from now; 1-365.", default: 7 },
            limit: { type: "integer", description: "Max topics, 1-200.", default: 20 },
            minMessages: { type: "integer", description: "Only topics with at least this many messages inside the window.", default: 0 },
            stream: { type: "string", description: "Restrict to one channel; name or slug, as in fhir_streams." },
        } },
    },
    {
        name: "fhir_thread", description: "Read a whole FHIR chat topic (all messages in order) by topicId, or by stream + topic.",
        inputSchema: { type: "object", properties: {
            topicId: { type: "integer" }, stream: { type: "string" }, topic: { type: "string" },
            limit: { type: "integer", default: 500 },
        } },
    },
    {
        name: "fhir_stats", description: "Size, time span, freshness and table/column layout of the FHIR chat mirror. Call before writing SQL.",
        inputSchema: { type: "object", properties: {} },
    },
    {
        name: "fhir_sql", description: "Run one read-only SELECT (or WITH) against the mirror, schema fhir. PostgreSQL 18. Use fhir_stats for the layout.",
        inputSchema: { type: "object", properties: {
            sql: { type: "string", description: "A single SELECT or WITH statement over schema fhir; catalogue tables are refused." },
            limit: { type: "integer", description: "Max rows returned, 1-2000; the answer says truncated:true when the cap cut it.", default: 1000 },
        }, required: ["sql"] },
    },
    {
        name: "fhir_streams", description: "List the mirrored channels with their topic and message counts. Use it before filtering by channel: names contain spaces ('bulk data'), URLs carry slugs ('bulk-data').",
        inputSchema: { type: "object", properties: {
            q: { type: "string", description: "Only channels whose name contains this text." },
            limit: { type: "integer", description: "Max channels, 1-500.", default: 100 },
        } },
    },
    {
        name: "fhir_message", description: "Read one message by its Zulip id (as returned by fhir_search) with a permalink that points at the exact post.",
        inputSchema: { type: "object", properties: {
            messageId: { type: "integer", description: "Zulip message id." },
        }, required: ["messageId"] },
    },
    {
        name: "fhir_person", description: "Summarise one author of the FHIR chat: how many messages and topics, over which period, and in which channels. Several addresses under the same name are summed into one person; a name matching different people is refused with the candidates.",
        inputSchema: { type: "object", properties: {
            person: { type: "string", description: "Email, or full name as shown in the chat. A short first name usually matches several people and is refused with the list." },
            limit: { type: "integer", description: "Max channels listed, 1-100.", default: 10 },
        }, required: ["person"] },
    },
];

async function callTool(name: string, args: any) {
    switch (name) {
        case "fhir_search": return await qSearch(args ?? {});
        case "fhir_hot": return await qHot(args ?? {});
        case "fhir_thread": return await qThread(args ?? {});
        case "fhir_stats": return await qStats();
        case "fhir_sql": return await qSql(args ?? {});
        case "fhir_streams": return await qStreams(args ?? {});
        case "fhir_message": return await qMessage(args ?? {});
        case "fhir_person": return await qPerson(args ?? {});
        default: throw new HttpError(400, `unknown tool: ${name}`);
    }
}

async function mcp(body: any, id: Identity, meta: { ip?: string; ua?: string }): Promise<any> {
    const rpc = (result: any) => ({ jsonrpc: "2.0", id: body?.id ?? null, result });
    const err = (code: number, message: string) => ({ jsonrpc: "2.0", id: body?.id ?? null, error: { code, message } });
    switch (body?.method) {
        case "initialize":
            return rpc({
                protocolVersion: "2024-11-05",
                capabilities: { tools: {} },
                serverInfo: { name: "fhirchat", version: "1.0.0", title: "FHIR community chat mirror (read-only)" },
                instructions: "Read-only mirror of chat.fhir.org. Start with fhir_stats (layout, row limits) and fhir_streams (channel names), then fhir_search / fhir_hot / fhir_thread / fhir_message / fhir_person, or fhir_sql for aggregates.",
            });
        case "notifications/initialized": case "notifications/cancelled": return null;
        case "ping": return rpc({});
        case "tools/list": return rpc({ tools: TOOLS });
        case "tools/call": {
            const started = performance.now();
            const toolName = String(body?.params?.name ?? "");
            const args = body?.params?.arguments ?? {};
            try {
                const out = await callTool(toolName, args);
                await audit({ id, endpoint: `mcp:${toolName}`, sql: args?.sql, params: args, rows: Array.isArray(out) ? out.length : undefined, ms: performance.now() - started, ok: true, ...meta });
                return rpc({ content: [{ type: "text", text: JSON.stringify(out, null, 1) }], structuredContent: Array.isArray(out) ? { items: out } : out });
            } catch (e) {
                const message = (e as Error).message;
                await audit({ id, endpoint: `mcp:${toolName}`, sql: args?.sql, params: args, ms: performance.now() - started, ok: false, error: message, ...meta });
                return rpc({ content: [{ type: "text", text: `error: ${message}` }], isError: true });
            }
        }
        default: return err(-32601, `method not found: ${body?.method}`);
    }
}

// ---------------------------------------------------------------- http

function json(data: any, status = 200): Response {
    return new Response(JSON.stringify(data, null, 1), { status, headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" } });
}

async function params(req: Request, url: URL): Promise<any> {
    if (req.method === "GET") return Object.fromEntries(url.searchParams);
    const text = await req.text();
    if (!text.trim()) return {};
    const type = req.headers.get("content-type") ?? "";
    if (type.includes("application/x-www-form-urlencoded")) return Object.fromEntries(new URLSearchParams(text));
    try { return JSON.parse(text); } catch { throw new HttpError(400, "body must be JSON"); }
}

const server = Bun.serve({
    port: PORT, hostname: HOST, idleTimeout: 60,
    async fetch(req) {
        const url = new URL(req.url);
        const path = url.pathname.replace(/\/+$/, "") || "/";
        const ip = req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ?? undefined;
        const ua = req.headers.get("user-agent") ?? undefined;
        const meta = { ip, ua };

        if (path === "/health" && PUBLIC_HEALTH) {
            try {
                const r: any[] = await admin`select ok, finished_at from fhirchat.sync_runs where finished_at is not null order by id desc limit 1`;
                return json({ ok: true, service: "fhirchat", lastSync: r[0] ?? null });
            } catch (e) { return json({ ok: false, error: (e as Error).message }, 503); }
        }

        let id: Identity;
        try { id = await identify(req); }
        catch (e) {
            const status = e instanceof HttpError ? e.status : 401;
            await audit({ id: null, endpoint: path, ms: 0, ok: false, error: (e as Error).message, ...meta });
            return json({ error: (e as Error).message, hint: "this service is reached through the hypermesh hub, which adds the signed X-Hn-Assertion header" }, status);
        }

        const started = performance.now();
        try {
            if (path === "/mcp") {
                if (req.method !== "POST") throw new HttpError(405, "POST required");
                const body = await params(req, url);
                const out = await mcp(body, id, meta);
                return out === null ? new Response(null, { status: 202 }) : json(out);
            }
            if (path === "/" || path === "/about") {
                return json({
                    service: "fhirchat", you: { name: id.name, email: id.email },
                    data: "read-only mirror of chat.fhir.org (public FHIR community Zulip), schema fhir",
                    endpoints: {
                        "GET /health": "liveness and last sync",
                        "GET|POST /stats": "size, freshness, table layout, row limits",
                        "GET|POST /streams": "channels with their size; q?, limit?",
                        "GET|POST /search": "q, stream?, sender?, days?, scope=messages|topics, limit?",
                        "GET|POST /hot": "days?, limit?, minMessages?, stream? — activity inside the window only",
                        "GET|POST /thread": "topicId | (stream + topic), limit?",
                        "GET|POST /message": "messageId — one message with a permalink to the post",
                        "GET|POST /person": "person (email or name), limit? — author activity",
                        "POST /sql": "{ sql, limit? } — one read-only SELECT/WITH over schema fhir",
                        "POST /mcp": "JSON-RPC MCP endpoint (tools: fhir_search, fhir_hot, fhir_thread, fhir_stats, fhir_sql, fhir_streams, fhir_message, fhir_person)",
                    },
                    limits: { defaultRows: DEFAULT_ROWS, maxRows: MAX_ROWS, statementTimeout: "30s", role: "fhir_reader (SELECT on schema fhir only)" },
                });
            }

            const a = await params(req, url);
            let out: any;
            if (path === "/sql") {
                if (req.method !== "POST") throw new HttpError(405, "POST required");
                out = await qSql(a);
            } else if (path === "/search") out = await qSearch(a);
            else if (path === "/hot") out = await qHot(a);
            else if (path === "/thread" || path === "/topic") out = await qThread(a);
            else if (path === "/streams") out = await qStreams(a);
            else if (path === "/message") out = await qMessage(a);
            else if (path === "/person") out = await qPerson(a);
            else if (path === "/stats") out = await qStats();
            else throw new HttpError(404, "no such endpoint");

            await audit({ id, endpoint: path, sql: a?.sql, params: a, rows: Array.isArray(out) ? out.length : out?.rowCount ?? out?.returned, ms: performance.now() - started, ok: true, ...meta });
            return json(Array.isArray(out) ? { count: out.length, items: out } : out);
        } catch (e) {
            const status = e instanceof HttpError ? e.status : 500;
            const message = (e as Error).message;
            await audit({ id, endpoint: path, ms: performance.now() - started, ok: false, error: message, ...meta });
            return json({ error: message }, status);
        }
    },
});

console.log(`fhirchat listening on http://${server.hostname}:${server.port} (aud ${AUDIENCE}, issuer ${ISSUER})`);
