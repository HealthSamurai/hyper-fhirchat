/**
 * Shows one HL7 FHIR JIRA issue as a page: status, resolution and vote, the spec and work group, the description,
 * the work group's decision, all comments, linked and similar issues, and the chat.fhir.org topics that mention it.
 *
 * Use to look at an issue on the canvas: `/rpc/fhirchat.issuePage?{"key":"FHIR-53811"}`. Linked and similar issues
 * open their own page, chat topics open fhirchat.topicPage. The same data as JSON: fhirchat.jiraIssue.
 * @view
 * @param opts.key Issue key, e.g. FHIR-53811.
 */
export default async function (ctx: Context, _session: Session | null, opts: {
    /** Issue key, e.g. FHIR-53811. */
    key: string;
}): Promise<string> {
    const w = ctx.fns.w;
    const esc = (text: string) => w.escape({ text });
    const i = await ctx.fns.fhirchat.jiraIssue({ key: opts.key });
    const self = (key: string) => ctx.fns.rpc.url({ fn: "fhirchat.issuePage", params: { key } });
    const topic = (topicId: number) => ctx.fns.rpc.url({ fn: "fhirchat.topicPage", params: { topicId } });
    const text = (s: unknown) => esc(String(s ?? ""))
        // One pass over URLs and bare keys, so a key inside a link is never linked twice. A jira.hl7.org issue link
        // and a bare FHIR-12345 open our issue page; other URLs open outside.
        .replace(/(https?:\/\/(?:(?!&quot;|&#39;|&lt;|&gt;)[^\s<>"'])+?)(?=[.,;:!?)]*(?:\s|&quot;|&#39;|&lt;|&gt;|$))|(^|[^\w/-])(FHIR-\d{3,6})\b/g, (m, url, pre, bare) => {
            const key = url ? /^https?:\/\/jira\.hl7\.org\/browse\/(FHIR-\d+)$/i.exec(url)?.[1]?.toUpperCase() : bare;
            if (key) return `${url ? "" : pre}<a class="w-link" href="${esc(self(key))}">${key}</a>`;
            return `<a class="w-link" href="${url}" target="_blank" rel="noopener">${url}</a>`;
        })
        .replace(/\n/g, "<br>");
    const tone = (status: string | null): types.w.Tone => /applied|published/i.test(status ?? "") ? "success"
        : /no change|duplicate|deferred/i.test(status ?? "") ? "neutral"
        : /resolved/i.test(status ?? "") ? "info" : "warning";
    const resTone = (r: string | null): types.w.Tone => /^persuasive/i.test(r ?? "") ? "success" : /not persuasive|retracted/i.test(r ?? "") ? "danger" : "neutral";
    // JIRA dates come as ISO or as "Tue, 22 Sep 2026 …" (vote_date is text); show both as YYYY-MM-DD.
    const date = (s: unknown) => { if (!s) return ""; const d = new Date(String(s)); return isNaN(+d) ? String(s) : d.toISOString().slice(0, 10); };

    const badges = [
        w.badge({ text: String(i.status ?? "—"), tone: tone(i.status) }),
        i.resolution && i.resolution !== "Unresolved" ? w.badge({ text: String(i.resolution), tone: resTone(i.resolution) }) : "",
        i.type ? w.badge({ text: String(i.type) }) : "",
    ].join(" ");
    const meta = `${esc(i.key)} · ${badges} · <a class="w-link" href="${esc(i.url)}" target="_blank" rel="noopener">open in JIRA</a> · <a class="w-link" href="${esc(ctx.fns.rpc.url({ fn: "fhirchat.searchPage", params: {} }))}">search</a>`;

    const facts = w.keyValue({ cols: 2, items: [
        { key: "Specification", value: String(i.specification ?? "") },
        { key: "Work group", value: String(i.work_group ?? "") },
        { key: "Vote", value: [i.vote, date(i.vote_date)].filter(Boolean).join(" · ") },
        { key: "Change", value: [i.change_category, i.change_impact].filter(Boolean).join(" · ") },
        { key: "Raised in", value: String(i.raised_in_version ?? "") },
        { key: "Applied for", value: String(i.applied_for_version ?? "") },
        { key: "Artifacts", value: [i.related_artifacts, i.related_pages].filter(Boolean).join(" · ") },
        { key: "Reporter", value: String(i.reporter ?? "") },
        { key: "Created", value: date(i.created_at) },
        { key: "Updated", value: date(i.updated_at) },
    ].filter((x) => x.value) });

    const cards: string[] = [];
    if (i.resolution_description) cards.push(w.card({ title: "Decision", icon: "gavel", body: `<div>${text(i.resolution_description)}</div>`, tone: "success" }));
    if (i.description) cards.push(w.card({ title: "Description", icon: "article", body: `<div>${text(i.description)}</div>` }));
    if (i.comments.length) cards.push(w.card({ title: `Comments (${i.comments.length})`, icon: "chats", body: w.box({ mix: { layout: "stack", gap: "s3" }, body: i.comments.map((c) => w.message({
        role: "peer", author: String(c.author ?? "?"), avatar: w.avatar({ name: String(c.author ?? "?"), size: 24 }),
        ts: c.created_at ? Date.parse(String(c.created_at)) : undefined, meta: date(c.created_at), html: `<div>${text(c.body)}</div>`,
    })).join("") }) }));
    if (i.discussions.length) cards.push(w.card({ title: `In the chat (${i.discussions.length})`, icon: "chat-circle-text", flush: true, body: w.list({ body: i.discussions.map((d) => w.listRow({
        label: d.topic, detail: `#${d.stream} · ${d.mentions} mention${d.mentions === 1 ? "" : "s"} · ${d.participants} people${d.machineFeed ? " · bot channel" : ""}`,
        icon: d.machineFeed ? "robot" : "chat-circle", hint: date(d.lastMentionAt), action: { href: topic(d.topicId) },
    })).join("") }) }));
    const issueRows = (rows: any[], label: string, icon: string) => rows.length ? w.card({ title: `${label} (${rows.length})`, icon, flush: true, body: w.list({ body: rows.map((r) => w.listRow({
        label: `${r.key}  ${r.title ?? "(not mirrored)"}`, detail: [r.kind, r.status, r.resolution].filter(Boolean).join(" · "),
        icon: "ticket", action: { href: self(r.key) },
    })).join("") }) }) : "";
    cards.push(issueRows(i.linked, "Linked issues", "link"), issueRows(i.similar, "Similar issues", "magnifying-glass"));

    return w.box({ mix: { layout: "stack", gap: "s4" }, body: w.heading({ title: i.title, meta }) + facts + cards.filter(Boolean).join("") });
}
