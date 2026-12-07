/**
 * Runs one read-only SELECT against the FHIR community chat mirror and returns its rows.
 *
 * For counts, rankings, time series and joins that the ready-made functions do not cover. The statement
 * must be a single `SELECT` or `WITH` over schema `fhir` (PostgreSQL 18); call `fhirchat.stats` first for
 * the table and column layout. The service executes it as a read-only role that can only read that schema,
 * with a 30 s statement timeout, so a query can never change or reach anything else. `rowCount` plus
 * `truncated` say whether the row limit cut the answer, and `limit` reports the cap that was applied.
 * Only schema `fhir` is queryable: catalogue tables (`information_schema`, `pg_catalog`, `current_user`) are
 * refused, so use `fhirchat.stats` for the layout instead of introspecting the database.
 * @param opts.sql One SELECT or WITH statement over schema fhir; no semicolon-separated second statement.
 * @param opts.limit Maximum rows returned. Without it the service applies its own default of 1000, so a bigger result is silently cut — pass it explicitly and check `truncated`. @default 1000 @minimum 1 @maximum 2000
 * @param opts.timeoutMs Give up waiting after this long, in milliseconds. @default 60000 @minimum 1000 @maximum 120000
 */
export default async function (
    ctx: Context,
    _session: Session | null,
    opts: {
        /** One SELECT or WITH statement over schema fhir; no semicolon-separated second statement. */
        sql: string;
        /** Maximum rows returned. Without it the service applies its own default of 1000, so a bigger result is silently cut — pass it explicitly and check `truncated`. @default 1000 @minimum 1 @maximum 2000 */
        limit?: number;
        /** Give up waiting after this long, in milliseconds. @default 60000 @minimum 1000 @maximum 120000 */
        timeoutMs?: number;
    },
): Promise<{ rowCount: number; truncated: boolean; limit: number; rows: Record<string, any>[]; sql: string }> {
    const sql = String(opts.sql ?? "").trim();
    if (!sql) throw new Error("fhirchat.sql: sql is required");
    return await ctx.fns.fhirchat.request({
        caller: "fhirchat.sql",
        path: "/sql",
        method: "POST",
        params: { sql, limit: Math.max(1, Math.min(2000, Math.round(opts.limit ?? 1000))) },
        timeoutMs: Math.max(1000, Math.min(120000, opts.timeoutMs ?? 60000)),
    });
}
