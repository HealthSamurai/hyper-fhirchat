/**
 * Local smoke test: starts a fake JWKS issuer, launches the server against it,
 * and exercises every endpoint with a signed assertion — plus the rejection paths.
 */
const PORT = 8899;
const JWKS_PORT = 8898;
const AUD = "test:fhirchat/smoke";
const ISS = `http://127.0.0.1:${JWKS_PORT}`;

const kp = await crypto.subtle.generateKey({ name: "RSASSA-PKCS1-v1_5", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" }, true, ["sign", "verify"]);
const jwk: any = await crypto.subtle.exportKey("jwk", kp.publicKey);
jwk.kid = "test-1"; jwk.alg = "RS256"; jwk.use = "sig";
delete jwk.key_ops; delete jwk.ext;

const jwks = Bun.serve({ port: JWKS_PORT, hostname: "127.0.0.1", fetch: () => Response.json({ keys: [jwk] }) });

const b64 = (o: any) => Buffer.from(JSON.stringify(o)).toString("base64url");
async function token(over: Record<string, any> = {}): Promise<string> {
    const now = Math.floor(Date.now() / 1000);
    const head = b64({ alg: "RS256", kid: "test-1", typ: "JWT" });
    const payload = b64({ iss: ISS, aud: AUD, sub: "u-test", email: "Tester@example.org", name: "Tester", hn_device: "dev1", iat: now, exp: now + 60, ...over });
    const sig = await crypto.subtle.sign({ name: "RSASSA-PKCS1-v1_5" }, kp.privateKey, new TextEncoder().encode(`${head}.${payload}`));
    return `${head}.${payload}.${Buffer.from(sig).toString("base64url")}`;
}

// Database URLs come from FHIRCHAT_ENV_FILE (default ~/.config/fhirchat.env) or the environment; nothing is printed.
const envPath = process.env.FHIRCHAT_ENV_FILE ?? `${process.env.HOME}/.config/fhirchat.env`;
const envFile = await Bun.file(envPath).text().catch(() => "");
const env: Record<string, string> = { ...process.env as any };
for (const line of envFile.split("\n")) { const i = line.indexOf("="); if (i > 0) env[line.slice(0, i)] = line.slice(i + 1); }
env.FHIRCHAT_PORT = String(PORT);
env.FHIRCHAT_ISSUER = ISS;
env.FHIRCHAT_JWKS_URI = `${ISS}/jwks`;
env.FHIRCHAT_AUDIENCE = AUD;

const proc = Bun.spawn(["bun", "server.ts"], { cwd: import.meta.dir, env, stdout: "pipe", stderr: "pipe" });
const base = `http://127.0.0.1:${PORT}`;
for (let i = 0; i < 60; i++) {
    try { const r = await fetch(`${base}/health`); if (r.ok) break; } catch {}
    await Bun.sleep(250);
}

let fails = 0;
async function check(label: string, want: number, path: string, init: RequestInit = {}, auth = true) {
    const headers: Record<string, string> = { "content-type": "application/json", ...(init.headers as any ?? {}) };
    if (auth) headers["x-hn-assertion"] = await token();
    const res = await fetch(base + path, { ...init, headers });
    const body: any = await res.json().catch(() => ({}));
    const ok = res.status === want;
    if (!ok) fails++;
    const brief = JSON.stringify(body);
    console.log(`${ok ? "ok  " : "FAIL"} ${label} → ${res.status} ${brief.slice(0, 160)}`);
    return body;
}

console.log("--- identity ---");
await check("no assertion → 401", 401, "/stats", {}, false);
await check("bare X-Hn-User ignored", 401, "/stats", { headers: { "x-hn-user": "boss@example.org" } }, false);
{
    const bad = (await token()).split(".");
    bad[2] = Buffer.from("nope").toString("base64url");
    const res = await fetch(base + "/stats", { headers: { "x-hn-assertion": bad.join(".") } });
    console.log(`${res.status === 401 ? "ok  " : "FAIL"} forged signature → ${res.status}`); if (res.status !== 401) fails++;
}
{
    const res = await fetch(base + "/stats", { headers: { "x-hn-assertion": await token({ aud: "hn:other/node/svc" }) } });
    console.log(`${res.status === 403 ? "ok  " : "FAIL"} wrong aud → ${res.status}`); if (res.status !== 403) fails++;
}
{
    const now = Math.floor(Date.now() / 1000);
    const res = await fetch(base + "/stats", { headers: { "x-hn-assertion": await token({ exp: now - 30 }) } });
    console.log(`${res.status === 401 ? "ok  " : "FAIL"} expired → ${res.status}`); if (res.status !== 401) fails++;
    const res2 = await fetch(base + "/stats", { headers: { "x-hn-assertion": await token({ exp: now + 3600 }) } });
    console.log(`${res2.status === 401 ? "ok  " : "FAIL"} long-lived → ${res2.status}`); if (res2.status !== 401) fails++;
}

console.log("--- data ---");
await check("stats", 200, "/stats");
await check("search", 200, "/search?q=subscription%20topic&limit=3");
await check("hot", 200, "/hot?days=30&limit=3");
const hot: any = await check("hot for thread", 200, "/hot?days=90&limit=1");
const topicId = hot?.items?.[0]?.topicId;
if (topicId) await check("thread", 200, `/thread?topicId=${topicId}&limit=3`);
await check("sql select", 200, "/sql", { method: "POST", body: JSON.stringify({ sql: "select name, count(*) from fhir.zulip_streams s join fhir.zulip_topics t on t.stream_id=s.id group by 1 order by 2 desc", limit: 5 }) });
await check("sql with", 200, "/sql", { method: "POST", body: JSON.stringify({ sql: "with x as (select 1 a) select * from x" }) });

console.log("--- sql guard ---");
for (const [label, sql] of [
    ["insert", "insert into fhir.zulip_streams values (99,'x',1,now())"],
    ["update", "update fhir.zulip_topics set topic='x'"],
    ["two statements", "select 1; drop table fhir.zulip_messages"],
    ["set role", "set role postgres"],
    ["copy program", "copy (select 1) to program 'id'"],
    ["pg_read_file", "select pg_read_file('/etc/passwd')"],
    ["create", "create table t(x int)"],
    ["grant", "grant all on schema fhir to public"],
] as const) await check(`reject ${label}`, 400, "/sql", { method: "POST", body: JSON.stringify({ sql }) });

await check("other schema denied", 500, "/sql", { method: "POST", body: JSON.stringify({ sql: "select count(*) from fhirchat.query_log" }) });
await check("hyper tables absent", 500, "/sql", { method: "POST", body: JSON.stringify({ sql: "select count(*) from public.agents" }) });
await check("row limit", 200, "/sql", { method: "POST", body: JSON.stringify({ sql: "select zulip_id from fhir.zulip_messages", limit: 5 }) });

console.log("--- catalogue is out of scope (the service must be no wider than its own description) ---");
for (const [label, sql] of [
    ["information_schema", "select count(*) from information_schema.tables"],
    ["pg_catalog", "select count(*) from pg_class"],
    ["current_user", "select current_user"],
    ["current_setting", "select current_setting('data_directory')"],
    ["version", "select version()"],
] as const) await check(`reject ${label}`, 400, "/sql", { method: "POST", body: JSON.stringify({ sql }) });

console.log("--- row cap is stated, not guessed ---");
{
    const d: any = await check("default limit reported", 200, "/sql", { method: "POST", body: JSON.stringify({ sql: "select zulip_id from fhir.zulip_messages" }) });
    const ok = d.limit === 1000 && d.rowCount === 1000 && d.truncated === true;
    console.log(`${ok ? "ok  " : "FAIL"} default limit is 1000 and says so (limit=${d.limit}, truncated=${d.truncated})`); if (!ok) fails++;
    const s: any = await check("stats states the limits", 200, "/stats");
    const ok2 = s?.rows?.defaultLimit === 1000 && s?.rows?.maxLimit === 2000 && typeof s?.notes?.channels === "string";
    console.log(`${ok2 ? "ok  " : "FAIL"} stats documents row limits and the channel-name trap`); if (!ok2) fails++;
}

console.log("--- channels: a slug must work, an unknown name must not be a silent zero ---");
{
    const byName: any = await check("search by channel name", 200, "/search?q=export&stream=bulk%20data&limit=3");
    const bySlug: any = await check("search by channel slug", 200, "/search?q=export&stream=bulk-data&limit=3");
    const ok = byName.count > 0 && byName.count === bySlug.count;
    console.log(`${ok ? "ok  " : "FAIL"} 'bulk data' and 'bulk-data' give the same answer (${byName.count} vs ${bySlug.count})`); if (!ok) fails++;
    const bad: any = await check("unknown channel refused with suggestions", 404, "/search?q=export&stream=bulkdata-nope");
    const ok2 = /unknown channel/.test(String(bad.error)) && /closest names/.test(String(bad.error));
    console.log(`${ok2 ? "ok  " : "FAIL"} unknown channel explains itself instead of returning nothing`); if (!ok2) fails++;
    const list: any = await check("streams", 200, "/streams?q=bulk&limit=5");
    const ok3 = list.count > 0 && list.items[0].stream && list.items[0].slug && list.items[0].messages > 0;
    console.log(`${ok3 ? "ok  " : "FAIL"} /streams lists channels with name, slug and size`); if (!ok3) fails++;
}

console.log("--- message permalink and author profile ---");
{
    const hits: any = await check("search gives a message permalink", 200, "/search?q=ndjson&limit=1");
    const hit = hits.items[0];
    const ok = typeof hit?.url === "string" && /\/near\/\d+$/.test(hit.url) && hit.topicUrl && hit.senderEmail;
    console.log(`${ok ? "ok  " : "FAIL"} a hit points at the exact post (${hit?.url?.slice(-20)})`); if (!ok) fails++;
    const one: any = await check("message by id", 200, `/message?messageId=${hit.messageId}`);
    const ok2 = one.messageId === hit.messageId && one.text && one.url.endsWith(`/near/${hit.messageId}`);
    console.log(`${ok2 ? "ok  " : "FAIL"} /message reads one post by id`); if (!ok2) fails++;
    await check("unknown message", 404, "/message?messageId=1");
    const who: any = await check("person", 200, `/person?person=${encodeURIComponent(hit.sender)}`);
    const ok3 = who.messages > 0 && Array.isArray(who.streams) && who.firstAt;
    console.log(`${ok3 ? "ok  " : "FAIL"} /person sums up an author (${who.name}: ${who.messages} messages)`); if (!ok3) fails++;
    const nobody: any = await check("unknown person refused with suggestions", 404, "/person?person=Nobody%20Whatsoever");
    const ok4 = /unknown person/.test(String(nobody.error));
    console.log(`${ok4 ? "ok  " : "FAIL"} unknown person explains itself`); if (!ok4) fails++;
}

console.log("--- topic search and one shape for an author ---");
{
    const t: any = await check("search scope=topics", 200, "/search?q=bulk%20export&scope=topics&limit=3");
    const ok = t.count > 0 && t.items[0].topicId && t.items[0].messageCount >= 0 && !("excerpt" in t.items[0]);
    console.log(`${ok ? "ok  " : "FAIL"} scope=topics ranks whole threads`); if (!ok) fails++;
    const th: any = await check("thread message shape", 200, `/thread?topicId=${t.items[0].topicId}&limit=2`);
    const m = th.messages[0];
    const ok2 = m.sender && m.senderEmail && m.messageId && m.url.includes("/near/");
    console.log(`${ok2 ? "ok  " : "FAIL"} thread messages use sender/senderEmail/messageId/url like search does`); if (!ok2) fails++;
}

console.log("--- every channel name survives the round trip through /streams ---");
{
    const all: any = await check("full channel list", 200, "/streams?limit=500");
    const slashed = all.items.filter((c: any) => String(c.stream).includes("/"));
    console.log(`     ${all.count} channels, ${slashed.length} of them with a slash in the name`);
    let broke = 0;
    const sample = [...slashed.slice(0, 25), ...all.items.slice(0, 25)];
    for (const c of sample) {
        for (const form of [c.stream, c.slug, String(c.stream).replace(/[ /]/g, "-")]) {
            const r = await fetch(`${base}/search?q=the&limit=1&stream=${encodeURIComponent(form)}`, { headers: { "x-hn-assertion": await token() } });
            if (r.status === 404) { broke++; console.log(`     FAIL channel '${c.stream}' is unreachable as '${form}'`); }
        }
    }
    console.log(`${broke === 0 ? "ok  " : "FAIL"} name, slug and dashed form all resolve for ${sample.length} channels (${broke} broken)`); if (broke) fails++;
    const nope: any = await check("a channel that does not exist", 404, "/search?q=the&stream=nope-channel");
    const ok = /unknown channel/.test(String(nope.error));
    console.log(`${ok ? "ok  " : "FAIL"} an invented channel is still refused, not silently matched`); if (!ok) fails++;
}

console.log("--- scope=topics must never be emptier than scope=messages ---");
{
    let worse = 0;
    for (const q of ["SMART on FHIR launch scopes", "bulk export ndjson", "terminology ValueSet expand", "online_access"]) {
        const m: any = await check(`messages: ${q}`, 200, `/search?limit=5&q=${encodeURIComponent(q)}`);
        const t: any = await check(`topics:   ${q}`, 200, `/search?scope=topics&limit=5&q=${encodeURIComponent(q)}`);
        if (m.count > 0 && t.count === 0) { worse++; console.log(`     FAIL '${q}' finds ${m.count} messages but 0 topics`); }
    }
    console.log(`${worse === 0 ? "ok  " : "FAIL"} a phrase that matches messages also yields topics (${worse} regressions)`); if (worse) fails++;
    const t: any = await check("topic hit counts its matching messages", 200, "/search?scope=topics&limit=1&q=bulk%20export");
    const ok = typeof t.items[0].matchedMessages === "number";
    console.log(`${ok ? "ok  " : "FAIL"} a topic hit says how many of its messages matched`); if (!ok) fails++;
}

// People for the identity checks are looked up in the mirror at run time, so no real address lives in this file:
// the busiest name that several addresses share, and one address of the busiest single-account author.
const rowsOf = (b: any): any[] => Array.isArray(b) ? b : (b?.rows ?? []);
const multiRow = rowsOf(await check("pick a multi-account author", 200, "/sql", { method: "POST", body: JSON.stringify({ limit: 1, sql:
    "with c as (select p.sender_full_name as name, count(distinct p.id) as accounts, sum(tp.message_count) as messages from fhir.zulip_participants p join fhir.zulip_topic_participants tp on tp.participant_id = p.id where p.sender_email not ilike '%bot@%' and p.sender_full_name !~* '(bot|notification|github|jira|\\mci\\M)' group by 1 having count(distinct p.id) between 2 and 10 order by 3 desc limit 20) select c.* from c where not exists (select 1 from fhir.zulip_participants q where q.sender_full_name <> c.name and (q.sender_full_name ilike c.name || ' %' or q.sender_full_name ilike '% ' || c.name)) order by c.messages desc" }) }))[0] ?? {};
const multiEmail = rowsOf(await check("pick one of its addresses", 200, "/sql", { method: "POST", body: JSON.stringify({ limit: 1, sql:
    `select sender_email as email from fhir.zulip_participants where sender_full_name = '${String(multiRow.name ?? "").replace(/'/g, "''")}' order by sender_email` }) }))[0]?.email ?? "";
const soloEmail = rowsOf(await check("pick a single-account author", 200, "/sql", { method: "POST", body: JSON.stringify({ limit: 1, sql:
    "select sender_email as email from fhir.zulip_participants where sender_full_name = 'Josh Mandel' order by sender_email" }) }))[0]?.email ?? "";
const MULTI = String(multiRow.name ?? ""), MULTI_ACCOUNTS = Number(multiRow.accounts ?? 0);
if (!MULTI || !multiEmail || !soloEmail) { console.log("FAIL could not pick test people from the mirror"); fails++; }

console.log("--- an ambiguous person must not be resolved silently ---");
{
    const amb: any = await check("short first name", 409, "/person?person=Josh");
    const ok = /matches \d+ different people/.test(String(amb.error)) && /messages/.test(String(amb.error));
    console.log(`${ok ? "ok  " : "FAIL"} 'Josh' lists the candidates with their volume instead of picking one`); if (!ok) fails++;
    const full: any = await check("full name", 200, "/person?person=Josh%20Mandel");
    const ok2 = full.messages > 10000;
    console.log(`${ok2 ? "ok  " : "FAIL"} the full name resolves to the person meant (${full.messages} messages)`); if (!ok2) fails++;
    const byMail: any = await check("exact email beats any ambiguity", 200, `/person?person=${encodeURIComponent(soloEmail)}`);
    const ok3 = byMail.email === soloEmail;
    console.log(`${ok3 ? "ok  " : "FAIL"} an exact email is never ambiguous`); if (!ok3) fails++;
    const bad: any = await check("unknown sender in search", 404, "/search?q=launch&sender=Nobody%20Here");
    const ok4 = /unknown person/.test(String(bad.error));
    console.log(`${ok4 ? "ok  " : "FAIL"} a misspelled sender is an error, like a misspelled channel`); if (!ok4) fails++;
    const good: any = await check("known sender in search", 200, "/search?q=launch&sender=Josh%20Mandel&limit=1");
    console.log(`${good.count > 0 ? "ok  " : "FAIL"} a real sender still filters`); if (!good.count) fails++;
}

console.log("--- one human with several addresses is one answer, several humans are a refusal ---");
{
    const multi: any = await check("a full name held by several accounts", 200, `/person?person=${encodeURIComponent(MULTI)}`);
    const ok = multi.accounts >= 2 && multi.accounts >= MULTI_ACCOUNTS && multi.emails?.length === multi.accounts && multi.messages > 0;
    console.log(`${ok ? "ok  " : "FAIL"} a multi-account name is summed across its ${multi.accounts} addresses (${multi.messages} messages), not reported as several people`); if (!ok) fails++;
    const one: any = await check("a name with a single account", 200, "/person?person=Josh%20Mandel");
    const ok2 = one.accounts === 1 && one.messages > 10000;
    console.log(`${ok2 ? "ok  " : "FAIL"} a single-account name still reports accounts:1`); if (!ok2) fails++;
    const byMail: any = await check("one address of a multi-account person", 200, `/person?person=${encodeURIComponent(multiEmail)}`);
    const ok3 = byMail.accounts === 1 && byMail.messages < multi.messages;
    console.log(`${ok3 ? "ok  " : "FAIL"} an exact email still answers for that address alone (${byMail.messages} of ${multi.messages})`); if (!ok3) fails++;
    const amb: any = await check("distinct people behind one first name", 409, "/person?person=Josh");
    const ok4 = /different people/.test(String(amb.error)) && !/</.test(String(amb.error).split("matches")[1] ?? "");
    console.log(`${ok4 ? "ok  " : "FAIL"} 'Josh' is refused as different people, listed by name`); if (!ok4) fails++;
    const senderMulti: any = await check("search by a multi-account author", 200, `/search?q=the&limit=1&sender=${encodeURIComponent(MULTI)}`);
    console.log(`${senderMulti.count >= 0 ? "ok  " : "FAIL"} sender accepts a multi-account name instead of refusing it`);
}

console.log("--- a machine feed must not outrank a human discussion ---");
{
    let bad = 0;
    for (const q of ["SMART on FHIR launch scopes", "bulk export ndjson", "online_access"]) {
        const t: any = await check(`topics: ${q}`, 200, `/search?scope=topics&limit=3&q=${encodeURIComponent(q)}`);
        if (t.items[0]?.machineFeed) { bad++; console.log(`     FAIL '${q}' is topped by the bot channel ${t.items[0].stream}`); }
    }
    console.log(`${bad === 0 ? "ok  " : "FAIL"} the first topic hit is a real discussion, not a github mirror (${bad} regressions)`); if (bad) fails++;
    const all: any = await check("a title-only hit explains itself", 200, "/search?scope=topics&limit=40&q=bulk%20export");
    const titleOnly = all.items.filter((i: any) => i.matchedMessages === 0);
    const ok = titleOnly.every((i: any) => i.matchedIn === "title") && all.items.every((i: any) => ["title", "messages", "both"].includes(i.matchedIn));
    console.log(`${ok ? "ok  " : "FAIL"} every hit says where it matched; ${titleOnly.length} matched by title alone`); if (!ok) fails++;
}

console.log("--- mcp ---");
await check("initialize", 200, "/mcp", { method: "POST", body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize" }) });
await check("tools/list", 200, "/mcp", { method: "POST", body: JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/list" }) });
await check("tools/call stats", 200, "/mcp", { method: "POST", body: JSON.stringify({ jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "fhir_stats", arguments: {} } }) });
await check("tools/call search", 200, "/mcp", { method: "POST", body: JSON.stringify({ jsonrpc: "2.0", id: 4, method: "tools/call", params: { name: "fhir_search", arguments: { q: "terminology", limit: 2 } } }) });
await check("tools/call bad sql", 200, "/mcp", { method: "POST", body: JSON.stringify({ jsonrpc: "2.0", id: 5, method: "tools/call", params: { name: "fhir_sql", arguments: { sql: "delete from fhir.zulip_messages" } } }) });
{
    const list: any = await check("tools/list has the new tools", 200, "/mcp", { method: "POST", body: JSON.stringify({ jsonrpc: "2.0", id: 6, method: "tools/list" }) });
    const names = (list.result?.tools ?? []).map((t: any) => t.name);
    const want = ["fhir_search", "fhir_hot", "fhir_thread", "fhir_stats", "fhir_sql", "fhir_streams", "fhir_message", "fhir_person", "jira_search", "jira_issue", "jira_list"];
    const ok = want.every((n) => names.includes(n));
    console.log(`${ok ? "ok  " : "FAIL"} MCP offers all ${want.length} tools (${names.length} listed)`); if (!ok) fails++;
    await check("tools/call streams", 200, "/mcp", { method: "POST", body: JSON.stringify({ jsonrpc: "2.0", id: 7, method: "tools/call", params: { name: "fhir_streams", arguments: { limit: 2 } } }) });
}

console.log("--- HL7 FHIR JIRA ---");
{
    const hits: any = await check("jira search", 200, "/jira/search?q=additional%20bindings&limit=5");
    const items = hits.items ?? [];
    const titled = items.filter((h: any) => /additional binding/i.test(h.title)).length;
    const ok = items.length > 0 && titled >= 3 && items.every((h: any) => /^FHIR-\d+$/.test(h.key) && h.url.endsWith(h.key));
    console.log(`${ok ? "ok  " : "FAIL"} issues with every term in the title come first (${titled} of ${items.length})`); if (!ok) fails++;
    const key = items[0]?.key ?? "FHIR-1";
    const one: any = await check("jira issue", 200, `/jira/issue?key=${key}`);
    const ok2 = one.key === key && Array.isArray(one.comments) && Array.isArray(one.linked) && Array.isArray(one.similar) && Array.isArray(one.discussions) && one.tsv === undefined;
    console.log(`${ok2 ? "ok  " : "FAIL"} one issue carries comments, links, similar issues and chat discussions, without the search vector`); if (!ok2) fails++;
    const talked: any = await check("an issue discussed in chat", 200, "/sql", { method: "POST", body: JSON.stringify({ limit: 1, sql: "select issue_key from fhir.jira_chat_links l join fhir.jira_issues i on i.key = l.issue_key group by 1 order by count(distinct topic_id) desc" }) });
    const talkedKey = rowsOf(talked)[0]?.issue_key;
    const withChat: any = await check("jira issue with chat", 200, `/jira/issue?key=${talkedKey}`);
    const ds = withChat.discussions ?? [];
    const firstBot = ds.findIndex((d: any) => d.machineFeed), lastHuman = ds.map((d: any) => !d.machineFeed).lastIndexOf(true);
    const ok3 = ds.length > 0 && ds.every((d: any) => d.url?.startsWith("https://chat.fhir.org/")) && (firstBot < 0 || firstBot > lastHuman);
    console.log(`${ok3 ? "ok  " : "FAIL"} chat topics of an issue have permalinks and bot channels come after people (${ds.length} topics)`); if (!ok3) fails++;
    await check("jira issue bad key", 400, "/jira/issue?key=drop%20table");
    await check("jira issue unknown", 404, "/jira/issue?key=FHIR-999999999");
    await check("jira search needs q", 400, "/jira/search");
    const bare: any = await check("jira search hasValue", 200, "/jira/search?q=hasValue&limit=50");
    const call: any = await check("jira search hasValue()", 200, "/jira/search?q=hasValue()&limit=50");
    const keysOf = (b: any) => (b.items ?? []).map((h: any) => h.key).sort().join(",");
    const ok6 = (bare.items ?? []).length >= 5 && keysOf(bare) === keysOf(call);
    console.log(`${ok6 ? "ok  " : "FAIL"} a FHIRPath call and its bare name find the same issues (${(bare.items ?? []).length})`); if (!ok6) fails++;
    await check("non-numeric limit is a 400, not a 500", 400, "/jira/search?q=binding&limit=abc");
    await check("non-numeric days is a 400", 400, "/jira/list?days=soon");
    await check("non-numeric limit on chat search is a 400", 400, "/search?q=binding&limit=lots");
    const filtered: any = await check("jira search filtered", 200, "/jira/search?q=binding&status=Applied&limit=5");
    const ok4 = (filtered.items ?? []).every((h: any) => /applied/i.test(h.status));
    console.log(`${ok4 ? "ok  " : "FAIL"} status filter holds`); if (!ok4) fails++;
    const groups: any = await check("jira list grouped", 200, "/jira/list?groupBy=work_group&limit=5");
    const ok5 = (groups.items ?? []).length > 0 && (groups.items ?? []).every((g: any) => typeof g.count === "number");
    console.log(`${ok5 ? "ok  " : "FAIL"} groupBy returns counts`); if (!ok5) fails++;
    await check("jira list bad group", 400, "/jira/list?groupBy=password");
    await check("jira list injection in filter is data", 200, "/jira/list?status=x%27%20or%201%3D1%20--&limit=2");
    await check("mcp jira_search", 200, "/mcp", { method: "POST", body: JSON.stringify({ jsonrpc: "2.0", id: 8, method: "tools/call", params: { name: "jira_search", arguments: { q: "must support", limit: 2 } } }) });
    await check("reader may query jira tables", 200, "/sql", { method: "POST", body: JSON.stringify({ sql: "select count(*) from fhir.jira_issues" }) });
}

console.log("--- audit ---");
const log = Bun.spawnSync(["psql", env.FHIRCHAT_ADMIN_URL!, "-tAc", "select endpoint||' '||coalesce(email,'-')||' ok='||ok from fhirchat.query_log order by id desc limit 8"]);
console.log(log.stdout.toString().trim());

proc.kill(); jwks.stop(true);
const err = await new Response(proc.stderr).text();
if (err.trim()) console.log("--- server stderr ---\n" + err.slice(0, 2000));
console.log(fails ? `\nFAILURES: ${fails}` : "\nall checks passed");
process.exit(fails ? 1 : 0);
