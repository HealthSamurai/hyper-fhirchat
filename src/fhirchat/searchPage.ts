/**
 * Shows a search over the FHIR community chat and HL7 FHIR JIRA as a page: one field, chat discussions and JIRA
 * issues side by side; a click opens fhirchat.topicPage or fhirchat.issuePage.
 *
 * Use as the entry page on the canvas: `/rpc/fhirchat.searchPage?{"q":"hasValue"}` (no q = an empty form). A query
 * that is an issue key (FHIR-12345) opens that issue directly. The same data as JSON: fhirchat.search with
 * scope "topics" and fhirchat.jiraSearch.
 * @view
 * @param opts.q Search text in websearch syntax.
 * @param opts.limit Maximum hits per column. @default 15 @minimum 1 @maximum 50
 */
export default async function (ctx: Context, _session: Session | null, opts: {
    /** Search text in websearch syntax. */
    q?: string;
    /** Maximum hits per column. @default 15 @minimum 1 @maximum 50 */
    limit?: number;
} = {}): Promise<string> {
    const w = ctx.fns.w;
    const esc = (text: string) => w.escape({ text });
    const q = String(opts.q ?? "").trim();
    const limit = Math.max(1, Math.min(50, Math.round(Number(opts.limit) || 15)));
    const self = ctx.fns.rpc.url({ fn: "fhirchat.searchPage", params: {} });
    // A plain GET form: the canvas tab follows it to /rpc/fhirchat.searchPage?q=…, so every search has its own address.
    const form = `<form method="get" action="${esc(self.split("?")[0]!)}" class="${w.mix({ mixes: [{ layout: "row", gap: "s2" }] })}">${w.input({ name: "q", type: "search", value: q, placeholder: "FHIRPath hasValue, must support, FHIR-53811 …", label: "Search the FHIR chat and JIRA" })}${w.button({ label: "Search", tone: "primary", submit: true })}</form>`;
    const head = w.heading({ title: "FHIR chat and JIRA", meta: "chat.fhir.org since 2016 · HL7 FHIR JIRA since 2014 · read-only mirror" });
    if (!q) return w.box({ mix: { layout: "stack", gap: "s4" }, body: head + form });

    const key = /^FHIR-\d{3,6}$/i.exec(q)?.[0]?.toUpperCase();
    if (key) return await ctx.fns.fhirchat.issuePage({ key });

    const [topics, issues] = await Promise.all([
        ctx.fns.fhirchat.search({ query: q, scope: "topics", limit }).catch((e: Error) => e),
        ctx.fns.fhirchat.jiraSearch({ query: q, limit }).catch((e: Error) => e),
    ]);
    const failed = (e: Error) => w.empty({ title: "Search failed", icon: "warning", hint: e.message, tone: "danger" });
    const date = (s: unknown) => s ? String(s).slice(0, 10) : "";
    const chat = topics instanceof Error ? failed(topics) : !(topics as any[]).length ? w.empty({ title: "No chat topics", icon: "chat-circle" }) : w.list({ body: (topics as any[]).map((t) => w.listRow({
        label: t.topic, detail: `#${t.stream} · ${t.messageCount} messages · ${t.participants} people${t.machineFeed ? " · bot channel" : ""}`,
        icon: t.machineFeed ? "robot" : "chat-circle", hint: date(t.latest),
        action: { href: ctx.fns.rpc.url({ fn: "fhirchat.topicPage", params: { topicId: t.topicId } }) },
    })).join("") });
    const jira = issues instanceof Error ? failed(issues) : !(issues as any[]).length ? w.empty({ title: "No JIRA issues", icon: "ticket" }) : w.list({ body: (issues as any[]).map((i) => w.listRow({
        label: i.title, meta: i.key, detail: [i.status, i.resolution, i.specification].filter(Boolean).join(" · "),
        icon: /applied|published/i.test(i.status ?? "") ? "check-circle" : "ticket", hint: date(i.updatedAt),
        action: { href: ctx.fns.rpc.url({ fn: "fhirchat.issuePage", params: { key: i.key } }) },
    })).join("") });
    const count = (x: unknown) => x instanceof Error ? "" : ` (${(x as any[]).length})`;
    const columns = `<div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(320px,1fr));gap:var(--s4,16px);align-items:start">${w.card({ title: `Chat${count(topics)}`, icon: "chats", flush: true, body: chat })}${w.card({ title: `JIRA${count(issues)}`, icon: "ticket", flush: true, body: jira })}</div>`;
    return w.box({ mix: { layout: "stack", gap: "s4" }, body: head + form + columns });
}
