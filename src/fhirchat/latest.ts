/**
 * Everything recent about one subject in one call: chat threads and JIRA issues that mention it, newest first.
 *
 * The first call for "what's new / the latest on X" (a FHIRPath function, a resource, an IG, an extension). Search
 * functions rank by relevance; this one ranks by time and says what is *about* the subject versus what only
 * mentions it: a chat thread whose title matches is `focus: "topic"`, otherwise `"mention"`; an issue with every
 * query term in its title is `focus: "title"`. Messages are grouped per thread (hit count, newest hit with its
 * permalink), so one busy thread does not crowd out the rest. Three service calls run in parallel (chat messages,
 * chat topics, JIRA); follow up with fhirchat.topic / fhirchat.jiraIssue on what matters.
 * @param opts.query Subject in PostgreSQL websearch syntax, e.g. `hasValue`, `"must support"`, `Observation OR vital`.
 * @param opts.days Window in days back from now. @default 365 @minimum 1 @maximum 7300
 * @param opts.stream Restrict the chat part to one channel (any form fhirchat.search accepts).
 * @param opts.specification Restrict the JIRA part to a specification, case-insensitive substring (e.g. "US Core").
 * @param opts.limit Maximum threads and maximum issues returned. @default 20 @minimum 1 @maximum 100
 */
export default async function (ctx: Context, _session: Session | null, opts: {
    /** Subject in PostgreSQL websearch syntax, e.g. `hasValue`, `"must support"`, `Observation OR vital`. */
    query: string;
    /** Window in days back from now. @default 365 @minimum 1 @maximum 7300 */
    days?: number;
    /** Restrict the chat part to one channel (any form fhirchat.search accepts). */
    stream?: string;
    /** Restrict the JIRA part to a specification, case-insensitive substring (e.g. "US Core"). */
    specification?: string;
    /** Maximum threads and maximum issues returned. @default 20 @minimum 1 @maximum 100 */
    limit?: number;
}): Promise<types.fhirchat.LatestFeed> {
    const query = String(opts.query ?? "").trim();
    if (!query) throw new Error("fhirchat.latest: query is required");
    const days = Math.max(1, Math.min(7300, Math.round(opts.days ?? 365)));
    const limit = Math.max(1, Math.min(100, Math.round(opts.limit ?? 20)));
    const since = new Date(Date.now() - days * 86_400_000).toISOString();
    const CAP = 200;
    const f = ctx.fns.fhirchat;
    const [messages, topics, jira] = await Promise.all([
        f.search({ query, scope: "messages", days, stream: opts.stream, limit: CAP }) as Promise<types.fhirchat.Hit[]>,
        f.search({ query, scope: "topics", stream: opts.stream, limit: 50 }) as Promise<types.fhirchat.TopicHit[]>,
        f.jiraSearch({ query, days, specification: opts.specification, limit: CAP }),
    ]);

    // Words of the query (no operators, no negated terms), to tell "about" from "mentions".
    const terms = query.replace(/"|\bOR\b/g, " ").split(/\s+/).filter((t) => t && !t.startsWith("-"))
        .map((t) => t.replace(/[.()\[\]]/g, " ").trim().toLowerCase()).filter(Boolean);
    const about = (title: string) => { const t = title.toLowerCase(); return terms.length > 0 && terms.every((x) => t.includes(x)); };

    const byTopic = new Map<number, types.fhirchat.LatestFeed["threads"][number]>();
    for (const m of messages) {
        const cur = byTopic.get(m.topicId);
        if (!cur) byTopic.set(m.topicId, {
            topicId: m.topicId, stream: m.stream, topic: m.topic, focus: about(m.topic) ? "topic" : "mention", hits: 1,
            messageCount: m.messageCount, lastAt: m.at, lastSender: m.sender, excerpt: (m.excerpt ?? "").slice(0, 300), url: m.url,
        });
        else {
            cur.hits++;
            if (m.at > cur.lastAt) Object.assign(cur, { lastAt: m.at, lastSender: m.sender, excerpt: (m.excerpt ?? "").slice(0, 300), url: m.url });
        }
    }
    // Threads titled after the subject with activity in the window, even when no message in the window matched.
    for (const t of topics) {
        if (byTopic.has(t.topicId) || !t.latest || t.latest < since || t.matchedIn === "messages" || !about(t.topic)) continue;
        byTopic.set(t.topicId, { topicId: t.topicId, stream: t.stream, topic: t.topic, focus: "topic", hits: 0, messageCount: t.messageCount,
            lastAt: t.latest, lastSender: null, excerpt: null, url: t.url });
    }
    for (const th of byTopic.values()) if (about(th.topic)) th.focus = "topic";
    const threads = [...byTopic.values()]
        .sort((a, b) => (a.focus === b.focus ? 0 : a.focus === "topic" ? -1 : 1) || b.lastAt.localeCompare(a.lastAt))
        .slice(0, limit)
        .sort((a, b) => b.lastAt.localeCompare(a.lastAt));

    const issues = jira.map((i) => ({
        key: i.key, title: i.title, status: i.status, resolution: i.resolution, specification: i.specification,
        updatedAt: i.updatedAt, focus: (about(i.title) ? "title" : "text") as "title" | "text", url: i.url,
    }))
        .sort((a, b) => (a.focus === b.focus ? 0 : a.focus === "title" ? -1 : 1) || String(b.updatedAt ?? "").localeCompare(String(a.updatedAt ?? "")))
        .slice(0, limit)
        .sort((a, b) => String(b.updatedAt ?? "").localeCompare(String(a.updatedAt ?? "")));

    const timeline = [
        ...threads.map((t) => ({ at: t.lastAt, kind: "chat" as const, focused: t.focus === "topic", title: `#${t.stream} › ${t.topic}`, ref: String(t.topicId), url: t.url })),
        ...issues.map((i) => ({ at: i.updatedAt ?? "", kind: "jira" as const, focused: i.focus === "title", title: `${i.key} ${i.title} [${i.status ?? "?"}]`, ref: i.key, url: i.url })),
    ].sort((a, b) => Number(b.focused) - Number(a.focused) || b.at.localeCompare(a.at));

    return { query, since, threads, issues, timeline, truncated: { messages: messages.length >= CAP, issues: jira.length >= CAP } };
}
