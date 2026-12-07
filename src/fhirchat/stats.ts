/**
 * Reports the size, time span, freshness and table layout of the FHIR community chat mirror.
 *
 * Call it before writing SQL with `fhirchat.sql`: the answer lists every table of schema `fhir` with its
 * columns, so a query can be written without guessing. Also tells how many messages, topics, channels and
 * people the mirror holds, the oldest and newest message, and when the mirror last synchronised — which is
 * how to check the data is current and the shared service is reachable at all.
 */
export default async function (
    ctx: Context,
    _session: Session | null,
    _opts: {} = {},
): Promise<types.fhirchat.MirrorStats> {
    return await ctx.fns.fhirchat.request({ caller: "fhirchat.stats", path: "/stats" }) as types.fhirchat.MirrorStats;
}
