/**
 * Lists HL7 FHIR JIRA issues by field filters, newest update first — or, with `groupBy`, counts them per value of
 * one field (how many issues per work group, per status, per specification …).
 *
 * Use for questions like "what is still triaged for US Core", "which work groups get the most change requests",
 * "what changed in the last week". Filters are case-insensitive substrings. For text search use
 * `fhirchat.jiraSearch`; for anything else, `fhirchat.sql` over `fhir.jira_issues` / `fhir.jira_comments`.
 * @param opts.specification Specification substring.
 * @param opts.workGroup Work group substring.
 * @param opts.status Status substring.
 * @param opts.resolution Resolution substring.
 * @param opts.type Issue type substring (Change Request, Technical Correction, Question, Comment).
 * @param opts.reporter Reporter username, exact.
 * @param opts.days Only issues updated within this many days.
 * @param opts.groupBy Count issues per value of this field instead of listing them.
 * @param opts.limit Maximum rows. @default 50 @minimum 1 @maximum 1000
 */
export default async function (
    ctx: Context,
    _session: Session | null,
    opts: {
        /** Specification substring. */
        specification?: string;
        /** Work group substring. */
        workGroup?: string;
        /** Status substring. */
        status?: string;
        /** Resolution substring. */
        resolution?: string;
        /** Issue type substring (Change Request, Technical Correction, Question, Comment). */
        type?: string;
        /** Reporter username, exact. */
        reporter?: string;
        /** Only issues updated within this many days. @minimum 1 */
        days?: number;
        /** Count issues per value of this field instead of listing them. */
        groupBy?: "specification" | "work_group" | "status" | "resolution" | "type" | "priority" | "reporter" | "assignee" | "applied_for_version" | "raised_in_version";
        /** Maximum rows. @default 50 @minimum 1 @maximum 1000 */
        limit?: number;
    } = {},
): Promise<any[]> {
    const out = await ctx.fns.fhirchat.request({
        caller: "fhirchat.jiraList",
        path: "/jira/list",
        params: {
            specification: opts.specification, workGroup: opts.workGroup, status: opts.status, resolution: opts.resolution,
            type: opts.type, reporter: opts.reporter, days: opts.days ? Math.round(opts.days) : undefined, groupBy: opts.groupBy,
            limit: Math.max(1, Math.min(1000, Math.round(opts.limit ?? 50))),
        },
    });
    return out?.items ?? [];
}
