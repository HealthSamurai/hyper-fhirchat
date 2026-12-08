/**
 * Shows one whole discussion of the public FHIR community chat as a page: messages in order with authors and
 * times, each with its permalink; FHIR-12345 keys in the text open the issue page.
 *
 * Use to read a topic on the canvas: `/rpc/fhirchat.topicPage?{"topicId":25390}` (topic ids come from
 * fhirchat.search, fhirchat.hot and fhirchat.jiraIssue). The same data as JSON: fhirchat.topic.
 * @view
 * @param opts.topicId Topic identifier in the mirror.
 * @param opts.limit Maximum messages, from the start of the discussion. @default 500 @minimum 1 @maximum 2000
 */
export default async function (ctx: Context, _session: Session | null, opts: {
    /** Topic identifier in the mirror. */
    topicId: number;
    /** Maximum messages, from the start of the discussion. @default 500 @minimum 1 @maximum 2000 */
    limit?: number;
}): Promise<string> {
    const w = ctx.fns.w;
    const esc = (text: string) => w.escape({ text });
    const t = await ctx.fns.fhirchat.topic({ topicId: Number(opts.topicId), limit: opts.limit ?? 500 });
    const issue = (key: string) => ctx.fns.rpc.url({ fn: "fhirchat.issuePage", params: { key } });
    // Escape first, then turn plain URLs and issue keys into links; nothing from the chat is rendered as HTML.
    const linkify = (text: string) => esc(text)
        // One pass over URLs and bare keys, so a key inside a link is never linked twice. A jira.hl7.org issue link
        // and a bare FHIR-12345 open our issue page; other URLs open outside.
        .replace(/(https?:\/\/(?:(?!&quot;|&#39;|&lt;|&gt;)[^\s<>"'])+?)(?=[.,;:!?)]*(?:\s|&quot;|&#39;|&lt;|&gt;|$))|(^|[^\w/-])(FHIR-\d{3,6})\b/g, (m, url, pre, bare) => {
            const key = url ? /^https?:\/\/jira\.hl7\.org\/browse\/(FHIR-\d+)$/i.exec(url)?.[1]?.toUpperCase() : bare;
            if (key) return `${url ? "" : pre}<a class="w-link" href="${esc(issue(key))}">${key}</a>`;
            return `<a class="w-link" href="${url}" target="_blank" rel="noopener">${url}</a>`;
        })
        .replace(/\n/g, "<br>");
    const messages = t.messages.map((m) => w.message({
        role: "peer",
        author: m.sender,
        avatar: w.avatar({ name: m.sender, size: 32 }),
        ts: Date.parse(m.at),
        meta: m.at.slice(0, 10),
        html: `<div>${linkify(m.text)}</div>`,
        trail: `<a class="w-link" href="${esc(m.url)}" target="_blank" rel="noopener" title="Open this message on chat.fhir.org">↗</a>`,
    })).join("");
    const search = ctx.fns.rpc.url({ fn: "fhirchat.searchPage", params: {} });
    const meta = [
        `#${esc(t.stream)}`,
        `${t.messageCount} messages${t.returned < t.messageCount ? ` (first ${t.returned} shown)` : ""}`,
        `<a class="w-link" href="${esc(t.url)}" target="_blank" rel="noopener">open on chat.fhir.org</a>`,
        `<a class="w-link" href="${esc(search)}">search</a>`,
    ].join(" · ");
    const summary = t.summary ? w.box({ body: esc(t.summary), mix: { text: "small", ink: "faint" } }) : "";
    return w.box({ body: w.heading({ title: t.topic, meta }) + summary + w.box({ body: messages, mix: { layout: "stack", gap: "s3" } }), mix: { layout: "stack", gap: "s4" } });
}
