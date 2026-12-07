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

/** A bounded integer parameter: absent → fallback, not a number → 400 (not NaN and a 500), out of range → clamped. */
function intParam(name: string, v: unknown, fallback: number, min: number, max: number): number {
    if (v === undefined || v === null || v === "") return fallback;
    const n = Number(v);
    if (!Number.isFinite(n)) throw new HttpError(400, `${name} must be a number`);
    return Math.max(min, Math.min(max, Math.trunc(n)));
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
    const limit = intParam("limit", a.limit, 100, 1, 500);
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
    const limit = intParam("limit", a.limit, 10, 1, 100);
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
    const limit = intParam("limit", a.limit, 20, 1, 200);
    const days = a.days ? intParam("days", a.days, 0, 1, 7300) : null;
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
    const days = intParam("days", a.days, 7, 1, 365);
    const limit = intParam("limit", a.limit, 20, 1, 200);
    const minMessages = intParam("minMessages", a.minMessages, 0, 0, 1_000_000);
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
    const limit = intParam("limit", a.limit, 500, 1, 2000);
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
    const { rows, truncated, limit } = await runReadOnly(sql, intParam("limit", a.limit, DEFAULT_ROWS, 1, MAX_ROWS));
    return { rowCount: rows.length, truncated, limit, rows, sql };
}

// ---------------------------------------------------------------- jira

// HL7 FHIR JIRA issues, loaded by the `fhir` plugin into fhir.jira_issues / jira_comments / jira_issue_links /
// jira_chat_links and copied here by sync.sh. Same ranking as the plugin's fhir.jiraSearch.
const JIRA_GROUPS = ["specification", "work_group", "status", "resolution", "type", "priority", "reporter", "assignee", "applied_for_version", "raised_in_version"] as const;
const JIRA_BROWSE = "https://jira.hl7.org/browse/";

function likeFilters(a: any, prefix = "i."): { sql: string; params: any[] } {
    const parts: string[] = [], params: any[] = [];
    const like = (col: string, v: any) => { if (v != null && String(v).trim()) { params.push(`%${String(v).trim()}%`); parts.push(`${prefix}${col} ilike $${params.length + 100}`); } };
    like("specification", a.specification); like("work_group", a.workGroup ?? a.work_group); like("status", a.status);
    like("resolution", a.resolution); like("type", a.type);
    if (a.reporter) { params.push(String(a.reporter)); parts.push(`${prefix}reporter = $${params.length + 100}`); }
    if (a.days) { params.push(intParam("days", a.days, 0, 1, 7300)); parts.push(`${prefix}updated_at > now() - make_interval(days => $${params.length + 100}::int)`); }
    return { sql: parts.join(" and "), params };
}

/** Renumbers the $101.. placeholders of likeFilters to follow `offset` fixed parameters. */
function placeFilters(sql: string, offset: number): string {
    return sql.replace(/\$(\d{3})/g, (_, n) => `$${Number(n) - 100 + offset}`);
}

async function qJiraSearch(a: { q?: string; specification?: string; workGroup?: string; status?: string; days?: number; limit?: number }) {
    // Paths and FHIRPath calls (Patient.name.hasValue()) are split the same way the index splits them.
    const q = String(a.q ?? (a as any).query ?? "").replace(/[.()\[\]]/g, " ").trim();
    if (!q) throw new HttpError(400, "q is required");
    const limit = intParam("limit", a.limit, 20, 1, 200);
    const f = likeFilters(a);
    const where = f.sql ? `where ${placeFilters(f.sql, 1)}` : "";
    const rows: any[] = await reader.unsafe(`
    with q as (select websearch_to_tsquery('english', $1) tq),
    ih as (select i.key, ts_rank('{0.02,0.05,0.2,1.0}', i.tsv, q.tq)
                         + case when to_tsvector('english', i.key || ' ' || regexp_replace(i.title, '[.()\\[\\]]', ' ', 'g')) @@ q.tq then 1 else 0 end r
             from fhir.jira_issues i, q where i.tsv @@ q.tq),
    ch as (select c.issue_key key, count(*) n, max(ts_rank_cd(c.tsv, q.tq)) r from fhir.jira_comments c, q where c.tsv @@ q.tq group by 1),
    h as (select coalesce(ih.key, ch.key) key, coalesce(ih.r,0) + coalesce(ch.r,0)*0.1 + ln(1+coalesce(ch.n,0))*0.02 score,
                 coalesce(ch.n,0) comment_matches, ih.key is not null in_issue from ih full join ch on ch.key = ih.key)
    select i.key, i.title, i.status, i.resolution, i.type, i.priority, i.specification, i.work_group, i.updated_at,
           i.comment_count, h.comment_matches, h.in_issue, round(h.score::numeric, 4) score,
           ts_headline('english', left(coalesce(nullif(i.description,''), i.title), 20000), (select tq from q),
             'MaxFragments=2,MaxWords=25,MinWords=8,StartSel=«,StopSel=»') excerpt
      from h join fhir.jira_issues i on i.key = h.key ${where}
     order by h.score desc, i.updated_at desc limit ${limit}`, [q, ...f.params]);
    return rows.map((r) => ({
        key: r.key, title: r.title, status: r.status, resolution: r.resolution, type: r.type, priority: r.priority,
        specification: r.specification, workGroup: r.work_group, updatedAt: r.updated_at,
        comments: Number(r.comment_count ?? 0), commentMatches: Number(r.comment_matches ?? 0),
        matchedIn: r.in_issue ? (Number(r.comment_matches) ? "both" : "issue") : "comments",
        score: Number(r.score), excerpt: r.excerpt, url: JIRA_BROWSE + r.key,
    }));
}

async function qJiraIssue(a: { key?: string }) {
    const key = String(a.key ?? "").trim().toUpperCase();
    if (!/^[A-Z][A-Z0-9]+-\d+$/.test(key)) throw new HttpError(400, "key must look like FHIR-12345");
    const found: any[] = await reader`select * from fhir.jira_issues where key = ${key}`;
    if (!found.length) throw new HttpError(404, `${key} is not in the mirror`);
    const issue = found[0]; delete issue.tsv; delete issue.embedding; delete issue.embed_hash;
    const comments: any[] = await reader`select id, author, created_at, body from fhir.jira_comments where issue_key = ${key} order by created_at, id`;
    const linked: any[] = await reader`
      select l.kind, l.related_key key, i.title, i.status, i.resolution
        from fhir.jira_issue_links l left join fhir.jira_issues i on i.key = l.related_key
       where l.issue_key = ${key} order by l.kind, l.related_key`;
    const similar: any[] = await reader`
      with q as (select to_tsquery('english', string_agg(w, ' | ')) tq
                   from (select distinct lexeme w from unnest(to_tsvector('english', ${String(issue.title ?? "").replace(/[.()\[\]]/g, " ")})) limit 12) x)
      select i.key, i.title, i.status, i.resolution, i.specification, round(ts_rank_cd(i.tsv, q.tq)::numeric, 4) score
        from fhir.jira_issues i, q
       where i.tsv @@ q.tq and i.key <> ${key}
         and (${issue.specification}::text is null or i.specification = ${issue.specification})
         and not exists (select 1 from fhir.jira_issue_links l where l.issue_key = ${key} and l.related_key = i.key)
       order by ts_rank_cd(i.tsv, q.tq) desc limit 5`;
    const discussions: any[] = await reader`
      with topics as (select distinct topic_id from fhir.jira_chat_links where issue_key = ${key}),
      per as (select m.stream_id, m.sender_email, count(*) c from fhir.zulip_messages m
               where m.stream_id in (select t.stream_id from fhir.zulip_topics t where t.id in (select topic_id from topics))
               group by 1, 2),
      bots as (select stream_id from per group by stream_id having max(c)::numeric / sum(c) > 0.9)
      select t.id topic_id, s.name stream, t.topic, t.message_count, t.participant_count,
             count(l.message_id)::int mentions, to_timestamp(max(m.timestamp)) last_mention_at, (b.stream_id is not null) machine_feed
        from fhir.jira_chat_links l join fhir.zulip_topics t on t.id = l.topic_id join fhir.zulip_streams s on s.id = t.stream_id
        join fhir.zulip_messages m on m.zulip_id = l.message_id left join bots b on b.stream_id = t.stream_id
       where l.issue_key = ${key}
       group by 1, 2, 3, 4, 5, b.stream_id
       order by (b.stream_id is not null), t.participant_count desc, max(m.timestamp) desc limit 20`;
    return {
        ...issue, url: JIRA_BROWSE + key,
        comments, linked: linked.map((l) => ({ ...l, url: JIRA_BROWSE + l.key })),
        similar: similar.map((s) => ({ ...s, score: Number(s.score), url: JIRA_BROWSE + s.key })),
        discussions: discussions.map((d) => ({
            topicId: Number(d.topic_id), stream: d.stream, topic: d.topic, messageCount: Number(d.message_count ?? 0),
            participants: Number(d.participant_count ?? 0), mentions: Number(d.mentions), lastMentionAt: d.last_mention_at,
            machineFeed: Boolean(d.machine_feed), url: topicUrl(d.stream, d.topic),
        })),
    };
}

async function qJiraList(a: any) {
    const limit = intParam("limit", a.limit, 50, 1, 1000);
    const f = likeFilters(a, "");
    const where = f.sql ? `where ${placeFilters(f.sql, 0)}` : "";
    if (a.groupBy) {
        if (!(JIRA_GROUPS as readonly string[]).includes(String(a.groupBy))) throw new HttpError(400, `groupBy must be one of ${JIRA_GROUPS.join(", ")}`);
        return await reader.unsafe(`select ${a.groupBy} as value, count(*)::int as count from fhir.jira_issues ${where} group by 1 order by 2 desc limit ${limit}`, f.params);
    }
    const rows: any[] = await reader.unsafe(`select key, title, status, resolution, type, priority, specification, work_group, reporter, updated_at, comment_count
        from fhir.jira_issues ${where} order by updated_at desc nulls last limit ${limit}`, f.params);
    return rows.map((r) => ({ ...r, url: JIRA_BROWSE + r.key }));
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
    {
        name: "jira_search", description: "Search HL7 FHIR JIRA issues (FHIR-*: change requests, technical corrections, questions on FHIR specifications and IGs) by text in title, description, resolution and comments. Issues whose title holds every term come first.",
        inputSchema: { type: "object", properties: {
            q: { type: "string", description: "Search text (websearch syntax: quotes, OR, -word)." },
            specification: { type: "string", description: "Filter by specification, case-insensitive substring (e.g. 'US Core')." },
            workGroup: { type: "string", description: "Filter by work group, substring." },
            status: { type: "string", description: "Filter by status, substring (e.g. 'Triaged', 'Resolved')." },
            days: { type: "integer", description: "Only issues updated within the last N days." },
            limit: { type: "integer", description: "Max results, 1-200.", default: 20 },
        }, required: ["q"] },
    },
    {
        name: "jira_issue", description: "Read one HL7 FHIR JIRA issue: all fields (status, resolution, vote, specification, work group, related artifacts), all comments, linked and similar issues, and chat.fhir.org topics that mention it.",
        inputSchema: { type: "object", properties: {
            key: { type: "string", description: "Issue key, e.g. FHIR-48479." },
        }, required: ["key"] },
    },
    {
        name: "jira_list", description: "List HL7 FHIR JIRA issues by field filters, newest update first, or count them grouped by one field (groupBy).",
        inputSchema: { type: "object", properties: {
            specification: { type: "string" }, workGroup: { type: "string" }, status: { type: "string" }, resolution: { type: "string" },
            type: { type: "string" }, reporter: { type: "string" },
            days: { type: "integer", description: "Only issues updated within the last N days." },
            groupBy: { type: "string", enum: JIRA_GROUPS as unknown as string[], description: "Return { value, count } rows grouped by this field." },
            limit: { type: "integer", description: "Max rows, 1-1000.", default: 50 },
        } },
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
        case "jira_search": return await qJiraSearch(args ?? {});
        case "jira_issue": return await qJiraIssue(args ?? {});
        case "jira_list": return await qJiraList(args ?? {});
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
                serverInfo: { name: "fhirchat", version: "1.2.0", title: "FHIR community chat and HL7 FHIR JIRA mirror (read-only)" },
                instructions: "Read-only mirror of chat.fhir.org and of HL7 FHIR JIRA (FHIR-* issues). Chat: start with fhir_stats (layout, row limits) and fhir_streams (channel names), then fhir_search / fhir_hot / fhir_thread / fhir_message / fhir_person, or fhir_sql for aggregates. JIRA: jira_search, then jira_issue for one issue with its comments and the chat topics that mention it; jira_list for filters and counts.",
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
                        "GET|POST /jira/search": "q, specification?, workGroup?, status?, days?, limit? — HL7 FHIR JIRA issues",
                        "GET|POST /jira/issue": "key — one issue with comments, linked and similar issues, and chat topics that mention it",
                        "GET|POST /jira/list": "specification?, workGroup?, status?, resolution?, type?, reporter?, days?, groupBy?, limit?",
                        "POST /mcp": "JSON-RPC MCP endpoint (tools: fhir_search, fhir_hot, fhir_thread, fhir_stats, fhir_sql, fhir_streams, fhir_message, fhir_person, jira_search, jira_issue, jira_list)",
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
            else if (path === "/jira/search") out = await qJiraSearch(a);
            else if (path === "/jira/issue") out = await qJiraIssue(a);
            else if (path === "/jira/list") out = await qJiraList(a);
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
