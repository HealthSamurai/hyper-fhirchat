/**
 * Shows one whole discussion of the public FHIR community chat as a page laid out like chat.fhir.org: channel and
 * topic bar, day separators, avatars, consecutive messages of one author grouped, the posted formatting (code,
 * quotes, mentions, emoji, links); FHIR-12345 keys and jira.hl7.org links open the issue page.
 *
 * Use to read a topic on the canvas: `/rpc/fhirchat.topicPage?{"topicId":25390}` (topic ids come from
 * fhirchat.search, fhirchat.hot and fhirchat.jiraIssue). The same data as JSON: fhirchat.topic. The posted html
 * comes from the mirror through fhirchat.sql and is cleaned (rpc.cleanHtml) before it is shown; when that fails the
 * plain text is shown instead.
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
    const topicId = Number(opts.topicId);
    if (!Number.isInteger(topicId) || topicId <= 0) throw new Error("fhirchat.topicPage: topicId must be a positive integer");
    const limit = Math.max(1, Math.min(2000, Number(opts.limit ?? 500)));
    const t = await ctx.fns.fhirchat.topic({ topicId, limit });
    const issue = (key: string) => ctx.fns.rpc.url({ fn: "fhirchat.issuePage", params: { key } });
    const ZULIP = "https://chat.fhir.org";

    // Posted html and avatars; the page still works from plain text when the service cannot answer this.
    const rich = new Map<number, { html: string; avatar: string | null }>();
    try {
        const r = await ctx.fns.fhirchat.sql({ sql: `select zulip_id, content, avatar_url from fhir.zulip_messages where topic_id = ${topicId} order by timestamp`, limit: 2000 });
        for (const row of r.rows) rich.set(Number(row.zulip_id), { html: String(row.content ?? ""), avatar: row.avatar_url ?? null });
    } catch { /* plain text fallback */ }

    // Plain text → html: escape, then link URLs and bare issue keys.
    const linkText = (text: string) => esc(text)
        .replace(/(https?:\/\/(?:(?!&quot;|&#39;|&lt;|&gt;)[^\s<>"'])+?)(?=[.,;:!?)]*(?:\s|&quot;|&#39;|&lt;|&gt;|$))|(^|[^\w/-])(FHIR-\d{3,6})\b/g, (_m, url, pre, bare) => {
            const key = url ? /^https?:\/\/jira\.hl7\.org\/browse\/(FHIR-\d+)$/i.exec(url)?.[1]?.toUpperCase() : bare;
            if (key) return `${url ? "" : pre}<a href="${esc(issue(key))}">${key}</a>`;
            return `<a href="${url}" target="_blank" rel="noopener">${url}</a>`;
        })
        .replace(/\n/g, "<br>");

    // Zulip html → safe html: cleaned, emoji sprites turned into characters, relative links made absolute,
    // issue links pointed at our issue page, bare issue keys in text linked.
    const zulipHtml = (html: string) => {
        let h = ctx.fns.rpc.cleanHtml({ html });
        h = h.replace(/<span[^>]*class="emoji emoji-([0-9a-f-]+)"[^>]*>[^<]*<\/span>/gi, (m, code) => {
            try { return String.fromCodePoint(...code.split("-").map((x: string) => parseInt(x, 16))); } catch { return m; }
        });
        h = h.replace(/(href|src)="\/(?!\/)/g, `$1="${ZULIP}/`);
        h = h.replace(/<a ([^>]*?)href="https?:\/\/jira\.hl7\.org\/browse\/(FHIR-\d+)"[^>]*>/gi, (_m, _pre, key) => `<a href="${esc(issue(key.toUpperCase()))}">`);
        h = h.replace(/<a (?![^>]*target=)([^>]*href="https?:[^"]*"[^>]*)>/gi, `<a $1 target="_blank" rel="noopener">`);
        // Bare keys in text nodes only, never inside a tag or an existing link.
        let inLink = 0;
        h = h.split(/(<[^>]+>)/).map((part) => {
            if (part.startsWith("<")) { if (/^<a\b/i.test(part)) inLink++; else if (/^<\/a>/i.test(part)) inLink = Math.max(0, inLink - 1); return part; }
            return inLink ? part : part.replace(/(^|[^\w/-])(FHIR-\d{3,6})\b/g, (_m, pre, key) => `${pre}<a href="${esc(issue(key))}">${key}</a>`);
        }).join("");
        return h;
    };

    const day = (iso: string) => new Date(iso).toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });
    const time = (iso: string) => iso.slice(11, 16);
    const initials = (name: string) => name.split(/\s+/).filter(Boolean).slice(0, 2).map((p) => p[0]!.toUpperCase()).join("") || "?";
    const hue = (name: string) => [...name].reduce((a, c) => (a * 31 + c.charCodeAt(0)) >>> 0, 7) % 360;
    const avatar = (name: string, url: string | null) => url && /^https:\/\//.test(url)
        ? `<img class="av" src="${esc(url)}" alt="" loading="lazy">`
        : `<span class="av av-i" style="background:hsl(${hue(name)} 45% 55%)">${esc(initials(name))}</span>`;

    const out: string[] = [];
    let lastDay = "", lastSender = "", lastAt = 0;
    for (const m of t.messages) {
        const at = Date.parse(m.at), d = day(m.at);
        const r = rich.get(m.messageId);
        let body = `<p>${linkText(m.text)}</p>`;
        if (r?.html) try { body = zulipHtml(r.html); } catch { /* keep the plain text */ }
        if (d !== lastDay) { out.push(`<div class="day"><span>${esc(d)}</span></div>`); lastDay = d; lastSender = ""; }
        const cont = m.sender === lastSender && at - lastAt < 15 * 60_000;
        const stamp = `<a class="tm" href="${esc(m.url)}" target="_blank" rel="noopener" title="${esc(m.at.replace("T", " ").slice(0, 16))} UTC — open on chat.fhir.org">${time(m.at)}</a>`;
        out.push(cont
            ? `<div class="msg cont"><div class="gut">${stamp}</div><div class="bd">${body}</div></div>`
            : `<div class="msg"><div class="gut">${avatar(m.sender, r?.avatar ?? null)}</div><div class="bd"><div class="hd"><b>${esc(m.sender)}</b>${stamp}</div>${body}</div></div>`);
        lastSender = m.sender; lastAt = at;
    }

    const search = ctx.fns.rpc.url({ fn: "fhirchat.searchPage", params: {} });
    const more = t.returned < t.messageCount ? ` · first ${t.returned} shown` : "";
    const css = `
.fzc{--ink:#1f2328;--faint:#6b7280;--line:#e5e7eb;--hover:#f6f8fa;--chan:#2f6f4f;font:14px/1.45 -apple-system,BlinkMacSystemFont,"Source Sans 3","Segoe UI",sans-serif;color:var(--ink);max-width:900px}
.fzc .bar{display:flex;align-items:center;gap:8px;padding:8px 12px;border:1px solid var(--line);border-radius:6px 6px 0 0;background:#fbfbfb;position:sticky;top:0;z-index:1}
.fzc .chan{background:var(--chan);color:#fff;border-radius:4px;padding:1px 8px;font-weight:600;white-space:nowrap}
.fzc .topic{font-weight:600;font-size:15px;flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.fzc .links{font-size:12px;color:var(--faint);white-space:nowrap}
.fzc .links a{color:var(--faint)}
.fzc .sum{border:1px solid var(--line);border-top:0;padding:8px 12px;font-size:13px;color:var(--faint);background:#fdfdf8;white-space:pre-line}
.fzc .feed{border:1px solid var(--line);border-top:0;border-radius:0 0 6px 6px;padding:4px 0 10px}
.fzc .day{display:flex;align-items:center;gap:8px;margin:12px 12px 4px;color:var(--faint);font-size:12px;font-weight:600}
.fzc .day::before,.fzc .day::after{content:"";flex:1;border-top:1px solid var(--line)}
.fzc .msg{display:grid;grid-template-columns:52px 1fr;padding:6px 12px 2px 0}
.fzc .msg.cont{padding-top:0}
.fzc .msg:hover{background:var(--hover)}
.fzc .gut{display:flex;justify-content:center;padding-top:2px}
.fzc .av{width:35px;height:35px;border-radius:6px;object-fit:cover;display:inline-flex;align-items:center;justify-content:center;color:#fff;font-size:13px;font-weight:600}
.fzc .hd{display:flex;align-items:baseline;gap:8px}
.fzc .hd b{font-weight:700}
.fzc .tm{font-size:12px;color:var(--faint);text-decoration:none}
.fzc .msg.cont .tm{visibility:hidden;padding-top:3px}
.fzc .msg.cont:hover .tm{visibility:visible}
.fzc .bd{min-width:0;overflow-wrap:anywhere}
.fzc .bd p{margin:2px 0 6px}
.fzc .bd a{color:#1f6feb}
.fzc .bd code{font:12.5px ui-monospace,SFMono-Regular,Menlo,monospace;background:#f0f1f3;border:1px solid #e1e3e6;border-radius:3px;padding:0 3px}
.fzc .bd pre{font:12.5px/1.4 ui-monospace,SFMono-Regular,Menlo,monospace;background:#f6f8fa;border:1px solid var(--line);border-radius:4px;padding:6px 8px;overflow:auto;margin:4px 0 8px}
.fzc .bd pre code{background:none;border:0;padding:0}
.fzc .bd blockquote{margin:4px 0 8px;padding-left:10px;border-left:3px solid #d0d7de;color:#57606a}
.fzc .bd ul,.fzc .bd ol{margin:2px 0 6px;padding-left:22px}
.fzc .bd img{max-width:320px;max-height:240px;border-radius:4px}
.fzc .bd table{border-collapse:collapse;margin:4px 0 8px}
.fzc .bd th,.fzc .bd td{border:1px solid var(--line);padding:2px 6px}
.fzc .user-mention,.fzc .user-group-mention{background:#e6f0fb;border-radius:3px;padding:0 3px;color:#1d4f91;font-weight:600;white-space:nowrap}
.fzc .message_inline_image{margin:4px 0}
.fzc .spoiler-header{font-weight:600}
`;
    return `<style>${css}</style><div class="fzc">
<div class="bar"><span class="chan">#${esc(t.stream)}</span><span class="topic">${esc(t.topic)}</span>
<span class="links">${t.messageCount} messages${more} · <a href="${esc(t.url)}" target="_blank" rel="noopener">chat.fhir.org ↗</a> · <a href="${esc(search)}">search</a></span></div>
${t.summary ? `<div class="sum">${esc(t.summary)}</div>` : ""}
<div class="feed">${out.join("\n")}</div></div>`;
}
