/**
 * Lists the channels of the public FHIR community chat with their size, so a channel filter never has to be guessed.
 *
 * Call it before passing `stream` to `fhirchat.search` or `fhirchat.hot`: a channel is stored under its real
 * name, which may hold spaces and slashes (`bulk data`, `smart/health-cards`), while a chat URL carries an
 * encoded slug (`bulk-data`, `smart%2Fhealth-cards`). Both fields come back and both work as a filter, so
 * either one can be passed straight through. The answer also says how many topics and messages a channel
 * holds and when it was last active — the quickest way to see where a subject actually lives.
 * @param opts.query Only channels whose name contains this text, case-insensitive.
 * @param opts.limit Maximum channels returned, busiest first. @default 100 @minimum 1 @maximum 500
 */
export default async function (
    ctx: Context,
    _session: Session | null,
    opts: {
        /** Only channels whose name contains this text, case-insensitive. */
        query?: string;
        /** Maximum channels returned, busiest first. @default 100 @minimum 1 @maximum 500 */
        limit?: number;
    } = {},
): Promise<types.fhirchat.Channel[]> {
    const answer = await ctx.fns.fhirchat.request({
        caller: "fhirchat.streams",
        path: "/streams",
        params: { q: opts.query, limit: Math.max(1, Math.min(500, Math.round(opts.limit ?? 100))) },
    });
    return (answer?.items ?? []) as types.fhirchat.Channel[];
}
