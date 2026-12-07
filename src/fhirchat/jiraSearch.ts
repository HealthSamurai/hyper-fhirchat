/**
 * Searches HL7 FHIR JIRA issues (FHIR-*: change requests, technical corrections and questions on the FHIR core
 * specification and implementation guides) by text in their title, description, resolution and comments.
 *
 * Use it to find what was asked, decided or changed about a FHIR topic, and why. Issues whose title holds every
 * term rank first; comment matches add a little. PostgreSQL websearch syntax: bare words are ANDed, "quoted
 * phrase" is exact, OR and -word work. Then read one issue with `fhirchat.jiraIssue`.
 * @param opts.query Search text in websearch syntax.
 * @param opts.specification Specification filter, case-insensitive substring (e.g. "US Core").
 * @param opts.workGroup Work group filter, case-insensitive substring.
 * @param opts.status Status filter, case-insensitive substring (e.g. "Triaged", "Applied").
 * @param opts.days Only issues updated within this many days.
 * @param opts.limit Maximum hits. @default 20 @minimum 1 @maximum 200
 */
export default async function (
    ctx: Context,
    _session: Session | null,
    opts: {
        /** Search text in websearch syntax. */
        query: string;
        /** Specification filter, case-insensitive substring (e.g. "US Core"). */
        specification?: string;
        /** Work group filter, case-insensitive substring. */
        workGroup?: string;
        /** Status filter, case-insensitive substring (e.g. "Triaged", "Applied"). */
        status?: string;
        /** Only issues updated within this many days. @minimum 1 */
        days?: number;
        /** Maximum hits. @default 20 @minimum 1 @maximum 200 */
        limit?: number;
    },
): Promise<types.fhirchat.IssueHit[]> {
    const query = String(opts.query ?? "").trim();
    if (!query) throw new Error("fhirchat.jiraSearch: query is required");
    const out = await ctx.fns.fhirchat.request({
        caller: "fhirchat.jiraSearch",
        path: "/jira/search",
        params: {
            q: query, specification: opts.specification, workGroup: opts.workGroup, status: opts.status,
            days: opts.days ? Math.round(opts.days) : undefined,
            limit: Math.max(1, Math.min(200, Math.round(opts.limit ?? 20))),
        },
    });
    return (out?.items ?? []) as types.fhirchat.IssueHit[];
}
