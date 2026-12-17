import { expect, test } from "bun:test";
import request from "./request";
import search from "./search";
import hot from "./hot";
import topic from "./topic";
import streams from "./streams";
import post from "./post";
import author from "./author";
import sql from "./sql";
import health from "./health";
import jiraSearch from "./jiraSearch";
import jiraIssue from "./jiraIssue";
import jiraList from "./jiraList";

type Call = { url: string; init: RequestInit };

/** ctx with the settings the functions read and a fetch that records the request and answers with `answer`. */
const mk = (answer: any, status = 200, settings: Record<string, string> = {}): { ctx: any; calls: Call[] } => {
    const calls: Call[] = [];
    const original = globalThis.fetch;
    globalThis.fetch = (async (url: any, init: any) => {
        calls.push({ url: String(url), init });
        return new Response(JSON.stringify(answer), { status, headers: { "content-type": "application/json" } });
    }) as any;
    const ctx: any = {
        restore: () => { globalThis.fetch = original; },
        fns: {
            settings: { getString: async (o: any) => ({ baseUrl: "https://fhirchat.example.org", ...settings })[o.key] ?? o.fallback ?? "" },
            fhirchat: {
                request: (o: any) => request(ctx, null, o),
            },
        },
    };
    return { ctx, calls };
};

test("fhirchat.request targets the configured service and parses its JSON answer", async () => {
    const { ctx, calls } = mk({ ok: true }, 200, { baseUrl: "https://fhirchat.example.org" });
    const out = await request(ctx, null, { path: "/health" });
    expect(out).toEqual({ ok: true });
    expect(calls[0]!.url).toBe("https://fhirchat.example.org/health");
    expect((calls[0]!.init as any).method).toBe("GET");
    ctx.restore();
});

test("fhirchat.request without a configured address explains which setting to fill", async () => {
    const { ctx, calls } = mk({ ok: true }, 200, { baseUrl: "" });
    await expect(request(ctx, null, { path: "/health" })).rejects.toThrow(/not set.*fhirchat\.baseUrl.*FHIRCHAT_BASE_URL/s);
    expect(calls.length).toBe(0);
    ctx.restore();
});

test("fhirchat.request honours the baseUrl setting, drops empty query parameters and sends no assertion of its own", async () => {
    const { ctx, calls } = mk({ items: [] }, 200, { baseUrl: "http://127.0.0.1:8787/" });
    await request(ctx, null, { path: "search", params: { q: "ndjson", stream: undefined, days: "", limit: 5 } });
    const url = new URL(calls[0]!.url);
    expect(url.origin).toBe("http://127.0.0.1:8787");
    expect(url.pathname).toBe("/search");
    expect(Object.fromEntries(url.searchParams)).toEqual({ q: "ndjson", limit: "5" });
    expect((calls[0]!.init.headers as any)["x-hn-assertion"]).toBeUndefined();
    ctx.restore();
});

test("fhirchat.request sends the configured assertion and posts a JSON body", async () => {
    const { ctx, calls } = mk({ rows: [] }, 200, { assertion: "head.body.sig" });
    await request(ctx, null, { path: "/sql", method: "POST", params: { sql: "select 1" } });
    expect((calls[0]!.init.headers as any)["x-hn-assertion"]).toBe("head.body.sig");
    expect(calls[0]!.init.body).toBe(JSON.stringify({ sql: "select 1" }));
    ctx.restore();
});

test("fhirchat.request explains a rejected identity instead of hiding it as a generic failure", async () => {
    const { ctx } = mk({ error: "X-Hn-Assertion required" }, 401);
    await expect(request(ctx, null, { path: "/stats" })).rejects.toThrow(/X-Hn-Assertion required.*hypermesh hub/s);
    ctx.restore();
});

test("fhirchat.request reports the service error message for an invalid query", async () => {
    const { ctx } = mk({ error: "only SELECT or WITH is allowed" }, 400);
    await expect(request(ctx, null, { path: "/sql", method: "POST", params: { sql: "delete from fhir.zulip_messages" } }))
        .rejects.toThrow(/^fhirchat\.request: only SELECT or WITH is allowed/);
    ctx.restore();
});

test("fhirchat.search requires a query, clamps the limit and returns the items of the answer", async () => {
    const { ctx, calls } = mk({ count: 1, items: [{ topicId: 7, stream: "implementers" }] });
    await expect(search(ctx, null, { query: "   " })).rejects.toThrow(/query is required/);
    const hits = await search(ctx, null, { query: "bulk export", limit: 9999, days: 30 });
    expect(hits).toEqual([{ topicId: 7, stream: "implementers" }] as any);
    expect(calls).toHaveLength(1); // the rejected empty query never reached the service
    const q = new URL(calls[0]!.url).searchParams;
    expect(q.get("q")).toBe("bulk export");
    expect(q.get("limit")).toBe("200");
    expect(q.get("days")).toBe("30");
    ctx.restore();
});

test("fhirchat.hot applies its documented defaults", async () => {
    const { ctx, calls } = mk({ items: [] });
    await hot(ctx, null, {});
    const q = new URL(calls[0]!.url).searchParams;
    expect([q.get("days"), q.get("limit"), q.get("minMessages")]).toEqual(["7", "20", "0"]);
    ctx.restore();
});

test("fhirchat.topic refuses an address that identifies no topic, and accepts stream plus topic", async () => {
    const { ctx, calls } = mk({ topicId: 3, messages: [] });
    await expect(topic(ctx, null, { stream: "implementers" })).rejects.toThrow(/topicId, or stream and topic/);
    await topic(ctx, null, { stream: "implementers", topic: "Bundle type" });
    const q = new URL(calls[0]!.url).searchParams;
    expect([q.get("stream"), q.get("topic"), q.get("limit")]).toEqual(["implementers", "Bundle type", "500"]);
    ctx.restore();
});

test("fhirchat.sql requires a statement and caps the row limit at the service maximum", async () => {
    const { ctx, calls } = mk({ rowCount: 0, truncated: false, rows: [], sql: "select 1" });
    await expect(sql(ctx, null, { sql: " " })).rejects.toThrow(/sql is required/);
    await sql(ctx, null, { sql: "select 1", limit: 50000 });
    expect(JSON.parse(String(calls[0]!.init.body))).toEqual({ sql: "select 1", limit: 2000 });
    ctx.restore();
});

test("fhirchat.streams asks for the channel catalogue with its documented default limit", async () => {
    const { ctx, calls } = mk({ count: 1, items: [{ stream: "bulk data", slug: "bulk-data", messages: 4059 }] });
    const list = await streams(ctx, null, { query: "bulk" });
    expect(list[0]!.slug).toBe("bulk-data");
    const q = new URL(calls[0]!.url).searchParams;
    expect([q.get("q"), q.get("limit")]).toEqual(["bulk", "100"]);
    ctx.restore();
});

test("fhirchat.post requires a message id and reads one post by it", async () => {
    const { ctx, calls } = mk({ messageId: 7, text: "hi", url: "https://chat.fhir.org/x/near/7" });
    await expect(post(ctx, null, { messageId: 0 })).rejects.toThrow(/messageId is required/);
    const one = await post(ctx, null, { messageId: 7 });
    expect(one.url).toContain("/near/7");
    expect(new URL(calls[0]!.url).searchParams.get("messageId")).toBe("7");
    ctx.restore();
});

test("fhirchat.author requires a person and clamps the channel list", async () => {
    const { ctx, calls } = mk({ name: "Josh Mandel", messages: 16306, streams: [] });
    await expect(author(ctx, null, { person: "  " })).rejects.toThrow(/person is required/);
    await author(ctx, null, { person: "Josh Mandel", limit: 9999 });
    const q = new URL(calls[0]!.url).searchParams;
    expect([q.get("person"), q.get("limit")]).toEqual(["Josh Mandel", "100"]);
    ctx.restore();
});

test("an unknown channel surfaces the service's suggestions instead of an empty result", async () => {
    const { ctx } = mk({ error: "unknown channel 'bulk-dta'; closest names are 'bulk data' — GET /streams lists them all" }, 404);
    await expect(search(ctx, null, { query: "export", stream: "bulk-dta" }))
        .rejects.toThrow(/fhirchat\.search: unknown channel .*closest names/s);
    ctx.restore();
});

test("every function names itself in its errors, never the internal transport", async () => {
    const { ctx } = mk({ error: "nope" }, 400);
    await expect(search(ctx, null, { query: "x" })).rejects.toThrow(/^fhirchat\.search: nope/);
    await expect(sql(ctx, null, { sql: "select 1" })).rejects.toThrow(/^fhirchat\.sql: nope/);
    await expect(topic(ctx, null, { topicId: 1 })).rejects.toThrow(/^fhirchat\.topic: nope/);
    await expect(post(ctx, null, { messageId: 1 })).rejects.toThrow(/^fhirchat\.post: nope/);
    await expect(author(ctx, null, { person: "x" })).rejects.toThrow(/^fhirchat\.author: nope/);
    await expect(streams(ctx, null, {})).rejects.toThrow(/^fhirchat\.streams: nope/);
    ctx.restore();
});

test("fhirchat.search passes the topic scope through so threads can be ranked instead of posts", async () => {
    const { ctx, calls } = mk({ items: [] });
    await search(ctx, null, { query: "bulk export", scope: "topics" });
    expect(new URL(calls[0]!.url).searchParams.get("scope")).toBe("topics");
    ctx.restore();
});

test("fhirchat.search sends a channel slug through untouched, so /streams output round-trips", async () => {
    const { ctx, calls } = mk({ items: [] });
    await search(ctx, null, { query: "launch", stream: "smart%2Fhealth-cards" });
    expect(new URL(calls[0]!.url).searchParams.get("stream")).toBe("smart%2Fhealth-cards");
    ctx.restore();
});

test("an ambiguous person is surfaced as the service's candidate list, not resolved locally", async () => {
    const { ctx } = mk({ error: "'Josh' matches 19 people in the chat: 'Josh Mandel' <x> 16306 messages — repeat with the full name or the email" }, 409);
    await expect(author(ctx, null, { person: "Josh" })).rejects.toThrow(/matches 19 people.*full name or the email/s);
    ctx.restore();
});

test("a sender that exists nowhere in the chat is an error, like an unknown channel", async () => {
    const { ctx } = mk({ error: "unknown person 'Nobody Here'; closest names are 'Nick Hermans'" }, 404);
    await expect(search(ctx, null, { query: "launch", sender: "Nobody Here" })).rejects.toThrow(/unknown person .*closest names/s);
    ctx.restore();
});

test("a name held by several addresses comes back as one person with the account count", async () => {
    const { ctx } = mk({ name: "Alex Example", email: "alex@example.org", accounts: 5, emails: ["a", "b", "c", "d", "e"], messages: 91, streams: [] });
    const who = await author(ctx, null, { person: "Alex Example" });
    expect([who.accounts, who.emails.length, who.messages]).toEqual([5, 5, 91]);
    ctx.restore();
});

test("different people behind one name stay an error the caller can act on", async () => {
    const { ctx } = mk({ error: "'Josh' matches 19 different people in the chat: 'Josh Mandel' 16306 messages — repeat with the full name or the email" }, 409);
    await expect(author(ctx, null, { person: "Josh" })).rejects.toThrow(/19 different people.*full name or the email/s);
    ctx.restore();
});

test("fhirchat.health reports an unreachable service as ok:false with the reason, without throwing", async () => {
    const { ctx } = mk({ error: "404 page not found" }, 404, { baseUrl: "http://127.0.0.1:1/" });
    const out = await health(ctx, null, {});
    expect(out.ok).toBe(false);
    expect(out.baseUrl).toBe("http://127.0.0.1:1");
    expect(out.error).toMatch(/404/);
    ctx.restore();
});

test("fhirchat.jiraSearch sends the query and filters to /jira/search and returns the hits", async () => {
    const { ctx, calls } = mk({ count: 1, items: [{ key: "FHIR-1", title: "t" }] });
    const hits = await jiraSearch(ctx, null, { query: " additional bindings ", specification: "US Core", limit: 500 });
    expect(hits.map((h) => h.key)).toEqual(["FHIR-1"]);
    const url = new URL(calls[0]!.url);
    expect(url.pathname).toBe("/jira/search");
    expect(url.searchParams.get("q")).toBe("additional bindings");
    expect(url.searchParams.get("specification")).toBe("US Core");
    expect(url.searchParams.get("limit")).toBe("200");
    expect(url.searchParams.has("status")).toBe(false);
    ctx.restore();
});

test("fhirchat.jiraSearch refuses an empty query before any request", async () => {
    const { ctx, calls } = mk({});
    await expect(jiraSearch(ctx, null, { query: "  " })).rejects.toThrow(/query is required/);
    expect(calls.length).toBe(0);
    ctx.restore();
});

test("fhirchat.jiraIssue normalises the key and rejects anything that is not one", async () => {
    const { ctx, calls } = mk({ key: "FHIR-48479", comments: [], linked: [], similar: [], discussions: [] });
    const one = await jiraIssue(ctx, null, { key: " fhir-48479 " });
    expect(one.key).toBe("FHIR-48479");
    expect(new URL(calls[0]!.url).searchParams.get("key")).toBe("FHIR-48479");
    await expect(jiraIssue(ctx, null, { key: "48479; drop table" })).rejects.toThrow(/not an issue key/);
    expect(calls.length).toBe(1);
    ctx.restore();
});

test("fhirchat.jiraIssue passes on the service's 'not mirrored' answer", async () => {
    const { ctx } = mk({ error: "FHIR-999999 is not in the mirror" }, 404);
    await expect(jiraIssue(ctx, null, { key: "FHIR-999999" })).rejects.toThrow(/fhirchat\.jiraIssue: FHIR-999999 is not in the mirror/);
    ctx.restore();
});

test("fhirchat.jiraList sends groupBy and filters to /jira/list", async () => {
    const { ctx, calls } = mk({ count: 2, items: [{ value: "FHIR Infrastructure", count: 10 }, { value: "Orders", count: 5 }] });
    const rows = await jiraList(ctx, null, { groupBy: "work_group", status: "Triaged", days: 30.4 });
    expect(rows.length).toBe(2);
    const url = new URL(calls[0]!.url);
    expect(url.pathname).toBe("/jira/list");
    expect([url.searchParams.get("groupBy"), url.searchParams.get("status"), url.searchParams.get("days"), url.searchParams.get("limit")]).toEqual(["work_group", "Triaged", "30", "50"]);
    ctx.restore();
});

test("latest merges chat and JIRA by time, groups messages per thread and puts on-subject items first", async () => {
    const { default: latest } = await import("./latest");
    const now = new Date().toISOString();
    const recent = (d: number) => new Date(Date.now() - d * 86_400_000).toISOString();
    const msg = (topicId: number, topic: string, at: string, sender = "A") => ({ topicId, stream: "fhirpath", topic, messageCount: 9, messageId: 1, sender, senderEmail: "", at, excerpt: "x", url: `m${topicId}${at}`, topicUrl: "t", rank: 1, subject: null, summary: null });
    const ctx: any = { fns: { fhirchat: {
        search: async (o: any) => o.scope === "topics"
            ? [{ topicId: 3, stream: "fhirpath", topic: "hasValue again", matchedIn: "title", latest: recent(2), messageCount: 4, url: "t3" }]
            : [msg(1, "other", recent(10)), msg(1, "other", recent(1), "B"), msg(2, "hasValue", recent(30))],
        jiraSearch: async () => [
            { key: "FHIR-1", title: "Clarify hasValue()", status: "Applied", resolution: null, specification: "s", updatedAt: recent(20), url: "u1" },
            { key: "FHIR-2", title: "Unrelated", status: "Submitted", resolution: null, specification: "s", updatedAt: now, url: "u2" },
        ],
    } } };
    const r = await latest(ctx, null, { query: "hasValue" });
    expect(r.threads.map((t) => [t.topicId, t.focus, t.hits])).toEqual([[1, "mention", 2], [3, "topic", 0], [2, "topic", 1]]);
    expect(r.threads[0]!.lastSender).toBe("B");
    expect(r.issues.map((i) => [i.key, i.focus])).toEqual([["FHIR-2", "text"], ["FHIR-1", "title"]]);
    expect(r.timeline.map((t) => t.ref)).toEqual(["3", "FHIR-1", "2", "FHIR-2", "1"]);
    expect(r.truncated).toEqual({ messages: false, issues: false });
});
