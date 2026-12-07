/**
 * Reads one whole topic of the public FHIR community chat: its messages in order, with authors and times.
 *
 * Addresses the topic either by the `topicId` that `fhirchat.search` and `fhirchat.hot` return, or by
 * `stream` plus the exact `topic` title. Use it after a search to read the actual discussion and quote it
 * with the permalink. Long topics are cut at `limit` messages from the start of the discussion.
 * @param opts.topicId Topic identifier in the mirror, as returned by fhirchat.search or fhirchat.hot.
 * @param opts.stream Channel name (`bulk data`) or URL slug (`bulk-data`); required when topicId is not given.
 * @param opts.topic Exact topic title; required when topicId is not given.
 * @param opts.limit Maximum messages returned, from the beginning of the topic. @default 500 @minimum 1 @maximum 2000
 */
export default async function (
    ctx: Context,
    _session: Session | null,
    opts: {
        /** Topic identifier in the mirror, as returned by fhirchat.search or fhirchat.hot. */
        topicId?: number;
        /** Channel name or URL slug; required when topicId is not given. */
        stream?: string;
        /** Exact topic title; required when topicId is not given. */
        topic?: string;
        /** Maximum messages returned, from the beginning of the topic. @default 500 @minimum 1 @maximum 2000 */
        limit?: number;
    },
): Promise<types.fhirchat.Discussion> {
    if (!opts.topicId && !(opts.stream && opts.topic)) throw new Error("fhirchat.topic: pass topicId, or stream and topic");
    return await ctx.fns.fhirchat.request({
        caller: "fhirchat.topic",
        path: "/thread",
        params: {
            topicId: opts.topicId ? Math.round(opts.topicId) : undefined,
            stream: opts.stream,
            topic: opts.topic,
            limit: Math.max(1, Math.min(2000, Math.round(opts.limit ?? 500))),
        },
    }) as types.fhirchat.Discussion;
}
