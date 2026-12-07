/**
 * Reads one HL7 FHIR JIRA issue in full: every field (status, resolution and its description, vote, specification,
 * work group, related artifacts and versions), all comments, linked and similar issues, and the chat.fhir.org
 * topics that mention it.
 *
 * Use after `fhirchat.jiraSearch`, or whenever an issue key (FHIR-12345) comes up — in a chat message, a spec
 * page or a question — to see what was decided and where it was discussed. Read a discussion with
 * `fhirchat.topic({ topicId })`. Unknown keys are an error saying the issue is not mirrored.
 * @param opts.key Issue key, e.g. FHIR-48479 (case-insensitive).
 */
export default async function (
    ctx: Context,
    _session: Session | null,
    opts: {
        /** Issue key, e.g. FHIR-48479 (case-insensitive). */
        key: string;
    },
): Promise<types.fhirchat.IssueRecord> {
    const key = String(opts.key ?? "").trim().toUpperCase();
    if (!/^[A-Z][A-Z0-9]+-\d+$/.test(key)) throw new Error(`fhirchat.jiraIssue: "${opts.key}" is not an issue key like FHIR-12345`);
    return await ctx.fns.fhirchat.request({ caller: "fhirchat.jiraIssue", path: "/jira/issue", params: { key } }) as types.fhirchat.IssueRecord;
}
