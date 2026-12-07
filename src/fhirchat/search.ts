/**
 * Full-text searches the public FHIR community chat and returns matching messages, or matching topics.
 *
 * Asks the shared fhirchat service (mirror of chat.fhir.org, every message since 2016) for text matching
 * `query`, ranked by relevance and recency. Use it to find how the FHIR community discussed a resource,
 * extension, IG, error or tool. `scope: "messages"` (the default) finds the exact posts and each hit carries
 * a permalink to that post; `scope: "topics"` ranks whole threads by their title and curated summary, which
 * is the better first call when looking for "the thread about X". Narrow with `stream`, `sender` or `days`.
 * Returns an empty array when nothing matches; an unknown `stream` is an error with suggestions, never a
 * silent empty answer.
 * @param opts.query Search text in PostgreSQL websearch syntax: bare words are ANDed, "quoted phrase" is exact, OR and -word work.
 * @param opts.scope Search message texts, or topic titles and summaries. @default messages
 * @param opts.stream Restrict to one channel. Any form resolves: the name (`smart/health-cards`), the slug fhirchat.streams returns (`smart%2Fhealth-cards`) or the all-dashes form (`smart-health-cards`).
 * @param opts.sender Restrict to one author: their email, or their full name. A full name covers all of that person's addresses; a name matching different people is an error listing them.
 * @param opts.days Only messages from the last N days; omit for the whole history. @minimum 1 @maximum 7300
 * @param opts.limit Maximum results returned. @default 20 @minimum 1 @maximum 200
 */
export default async function (
    ctx: Context,
    _session: Session | null,
    opts: {
        /** Search text in PostgreSQL websearch syntax: bare words are ANDed, "quoted phrase" is exact, OR and -word work. */
        query: string;
        /** Search message texts, or topic titles and summaries. @default messages */
        scope?: "messages" | "topics";
        /** Restrict to one channel. Any form resolves: the name (`smart/health-cards`), the slug fhirchat.streams returns (`smart%2Fhealth-cards`) or the all-dashes form (`smart-health-cards`). */
        stream?: string;
        /** Restrict to one author: their email, or their full name. A full name covers all of that person's addresses; a name matching different people is an error listing them. */
        sender?: string;
        /** Only messages from the last N days; omit for the whole history. @minimum 1 @maximum 7300 */
        days?: number;
        /** Maximum results returned. @default 20 @minimum 1 @maximum 200 */
        limit?: number;
    },
): Promise<types.fhirchat.Hit[] | types.fhirchat.TopicHit[]> {
    const query = String(opts.query ?? "").trim();
    if (!query) throw new Error("fhirchat.search: query is required");
    const answer = await ctx.fns.fhirchat.request({
        caller: "fhirchat.search",
        path: "/search",
        params: {
            q: query,
            scope: opts.scope,
            stream: opts.stream,
            sender: opts.sender,
            days: opts.days ? Math.max(1, Math.min(7300, Math.round(opts.days))) : undefined,
            limit: Math.max(1, Math.min(200, Math.round(opts.limit ?? 20))),
        },
    });
    return (answer?.items ?? []) as types.fhirchat.Hit[] | types.fhirchat.TopicHit[];
}
