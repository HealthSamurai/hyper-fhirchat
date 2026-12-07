/**
 * Lists the most active topics of the public FHIR community chat in a recent window.
 *
 * Asks the shared fhirchat service for topics ranked by recent messages and distinct participants
 * (`score = messages + 2 × participants`). Use it to see what the FHIR community is discussing now,
 * to prepare a digest, or to pick a topic to read with `fhirchat.topic`. Raise `minMessages` to drop
 * one-off questions; pass `stream` for a single channel.
 * @param opts.days Activity window in days. @default 7 @minimum 1 @maximum 365
 * @param opts.limit Maximum topics returned. @default 20 @minimum 1 @maximum 200
 * @param opts.minMessages Only topics with at least this many messages inside the window. @default 0 @minimum 0
 * @param opts.stream Restrict to one channel; any form fhirchat.streams shows resolves, and an unknown name is an error with suggestions.
 */
export default async function (
    ctx: Context,
    _session: Session | null,
    opts: {
        /** Activity window in days. @default 7 @minimum 1 @maximum 365 */
        days?: number;
        /** Maximum topics returned. @default 20 @minimum 1 @maximum 200 */
        limit?: number;
        /** Only topics with at least this many messages inside the window. @default 0 @minimum 0 */
        minMessages?: number;
        /** Restrict to one channel; any form fhirchat.streams shows resolves, and an unknown name is an error with suggestions. */
        stream?: string;
    } = {},
): Promise<types.fhirchat.HotTopic[]> {
    const answer = await ctx.fns.fhirchat.request({
        caller: "fhirchat.hot",
        path: "/hot",
        params: {
            days: Math.max(1, Math.min(365, Math.round(opts.days ?? 7))),
            limit: Math.max(1, Math.min(200, Math.round(opts.limit ?? 20))),
            minMessages: Math.max(0, Math.round(opts.minMessages ?? 0)),
            stream: opts.stream,
        },
    });
    return (answer?.items ?? []) as types.fhirchat.HotTopic[];
}
