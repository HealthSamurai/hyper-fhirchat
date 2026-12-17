import { expect, test } from "bun:test";
import topicPage from "./topicPage";
import issuePage from "./issuePage";
import searchPage from "./searchPage";

// A tiny stand-in for the w widgets: enough to see what each page puts where, and that data arrives escaped.
const esc = (s: string) => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");
// Like the real widgets: text fields (title, author, label, …) are escaped, html/body/meta/avatar/trail are trusted.
const TRUSTED = new Set(["html", "body", "meta", "avatar", "trail", "actions", "footer", "lead", "control"]);
const tag = (name: string) => (o: any) => `<${name}>${Object.entries(o).map(([k, v]) => typeof v === "string" ? `${k}=${TRUSTED.has(k) ? v : esc(v)}` : `${k}=${JSON.stringify(v)}`).join("|")}</${name}>`;
const w: any = new Proxy({ escape: ({ text }: any) => esc(text), mix: () => "mix", box: ({ body }: any) => `<box>${body}</box>`, list: ({ body }: any) => `<list>${body}</list>` }, { get: (t, k: string) => t[k] ?? tag(k) });
const url = ({ fn, params }: any) => `/rpc/${fn}?${encodeURIComponent(JSON.stringify(params ?? {}))}`;

const topic = {
    topicId: 7, stream: "fhirpath", topic: "hasValue", subject: null, summary: "about <b>hasValue</b>", url: "https://chat.fhir.org/#t", topicUrl: "https://chat.fhir.org/#t",
    messageCount: 3, returned: 2,
    messages: [
        { messageId: 1, sender: "A <script>", senderEmail: "a@example.org", at: "2026-01-05T10:00:00.000Z", url: "https://chat.fhir.org/#m1",
          text: "see FHIR-41458 and https://jira.hl7.org/browse/FHIR-53948 and https://hl7.org/fhir/fhirpath.html.\n<img src=x onerror=alert(1)> \"q\" https://x.org/\"onmouseover=alert(1)" },
        { messageId: 2, sender: "B", senderEmail: "b@example.org", at: "2026-01-05T11:00:00.000Z", url: "https://chat.fhir.org/#m2", text: "plain" },
    ],
};
const issue = {
    key: "FHIR-53811", title: "Clarify <hasValue()>", description: "continuation of https://jira.hl7.org/browse/FHIR-44742", status: "Applied", resolution: "Persuasive",
    type: "Change Request", priority: "Medium", specification: "FHIR Core (FHIR)", work_group: "FHIR Infrastructure", resolution_description: "Will make <changes>",
    vote: "X/Y: 11-0-0", vote_date: "Tue, 22 Sep 2026 00:00:00 -0400", change_category: null, change_impact: null, related_artifacts: "FHIRPath", related_pages: null, related_url: null,
    raised_in_version: "R6", applied_for_version: null, reporter: "r", assignee: null, created_at: "2026-01-05T00:00:00.000Z", updated_at: "2026-11-15T00:00:00.000Z", resolved_at: null,
    url: "https://jira.hl7.org/browse/FHIR-53811",
    comments: [{ id: 1, author: "gino", created_at: "2026-01-20T21:36:00.000Z", body: "FHIR-53948 covers it" }],
    linked: [{ kind: "related", key: "FHIR-1", title: null, status: null, resolution: null, url: "u" }],
    similar: [{ key: "FHIR-2", title: "t2", status: "Applied", resolution: "Persuasive", specification: "s", score: 1, url: "u" }],
    discussions: [{ topicId: 7, stream: "fhirpath", topic: "hasValue", messageCount: 60, participants: 10, mentions: 1, lastMentionAt: "2026-01-05T00:00:00.000Z", machineFeed: false, url: "u" }],
};
const mk = (over: any = {}) => ({ fns: { w, rpc: { url }, fhirchat: { topic: async () => topic, jiraIssue: async () => issue, search: async () => [], jiraSearch: async () => [], issuePage: async (o: any) => `issuePage:${o.key}`, ...over } } } as any);

test("topicPage escapes chat text and names, and links issue keys to the issue page exactly once", async () => {
    const html = await topicPage(mk(), null, { topicId: 7 });
    expect(html).not.toContain("<img");
    expect(html).not.toContain("<script>");
    expect(html).toContain("&lt;img src=x onerror=alert(1)&gt;");
    expect(html).not.toMatch(/href="[^"]*"onmouseover/);
    expect(html).toContain(`href="https://x.org/" target="_blank"`);
    expect(html).toContain(`href="${esc(url({ fn: "fhirchat.issuePage", params: { key: "FHIR-41458" } }))}">FHIR-41458</a>`);
    expect(html).toContain(`href="${esc(url({ fn: "fhirchat.issuePage", params: { key: "FHIR-53948" } }))}">FHIR-53948</a>`);
    expect(html).not.toContain("jira.hl7.org/browse/FHIR-53948");
    expect(html).toContain(`href="https://hl7.org/fhir/fhirpath.html" target="_blank"`);
    expect(html).toContain("first 2 shown");
    expect(html).not.toContain("<b>hasValue</b>");
});

test("issuePage shows the decision, the vote date as YYYY-MM-DD, comments, links and chat topics as pages", async () => {
    const html = await issuePage(mk(), null, { key: "FHIR-53811" });
    expect(html).toContain("Clarify &lt;hasValue()&gt;");
    expect(html).toContain("Will make &lt;changes&gt;");
    expect(html).toContain("X/Y: 11-0-0 · 2026-09-22");
    expect(html).toContain(`>FHIR-44742</a>`);
    expect(html).toContain(esc(url({ fn: "fhirchat.topicPage", params: { topicId: 7 } })));
    expect(html).toContain(esc(url({ fn: "fhirchat.issuePage", params: { key: "FHIR-2" } })).replace(/&quot;/g, "\""));
    expect(html).toContain("(not mirrored)");
});

test("searchPage: no query is just the form, an issue key opens the issue, a failure shows in its own column", async () => {
    expect(await searchPage(mk(), null, {})).toContain("name=q");
    expect(await searchPage(mk(), null, { q: " fhir-53811 " })).toBe("issuePage:FHIR-53811");
    const html = await searchPage(mk({ search: async () => { throw new Error("service down"); }, jiraSearch: async () => [{ key: "FHIR-9", title: "t", status: "Applied", resolution: "", specification: "s", updatedAt: "2026-01-01" }] }), null, { q: "x" });
    expect(html).toContain("service down");
    expect(html).toContain("FHIR-9");
});

test("topicPage shows posted Zulip html cleaned, with emoji, mentions, issue links and grouped authors", async () => {
    const rows = [
        { zulip_id: 1, avatar_url: "https://avatars.example.org/a.png", content: `<p><span class="user-mention" data-user-id="9">@Bryn</span> see <a href="http://jira.hl7.org/browse/FHIR-41458">FHIR-41458</a> and FHIR-5555 <code>hasValue()</code> <span aria-label="smile" class="emoji emoji-1f642" role="img" title="smile">:smile:</span><img src=x onerror=alert(1)><script>alert(1)</script></p>` },
        { zulip_id: 2, avatar_url: null, content: `<p><a href="/user_uploads/1/x.png">x.png</a></p>` },
    ];
    const cleanHtml = ({ html }: any) => html.replace(/<script[\s\S]*?<\/script>/g, "").replace(/ on\w+=[^\s>]+/g, "");
    const two = { ...topic, messages: [topic.messages[0], { ...topic.messages[1], sender: "A <script>", at: "2026-01-05T10:05:00.000Z" }] };
    const html = await topicPage(mk({ topic: async () => two, sql: async () => ({ rows }) }) as any, null, { topicId: 7 });
    const ctx2: any = mk({ topic: async () => two, sql: async () => ({ rows }) }); ctx2.fns.rpc.cleanHtml = cleanHtml;
    const h = await topicPage(ctx2, null, { topicId: 7 });
    expect(h).not.toContain("<script>alert");
    expect(h).not.toContain("onerror");
    expect(h).toContain("🙂");
    expect(h).toContain(`class="user-mention"`);
    expect(h).toContain(`href="${esc(url({ fn: "fhirchat.issuePage", params: { key: "FHIR-41458" } }))}">FHIR-41458</a>`);
    expect(h).toContain(`">FHIR-5555</a>`);
    expect(h).toContain(`href="https://chat.fhir.org/user_uploads/1/x.png" target="_blank"`);
    expect(h).toContain(`<img class="av" src="https://avatars.example.org/a.png"`);
    expect(h.match(/class="msg cont"/g)?.length).toBe(1);
    expect(h).toContain(`class="day"`);
    expect(html).toContain("&lt;img src=x"); // without cleanHtml the page falls back to plain text
});
