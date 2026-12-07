/** One HL7 FHIR JIRA issue in full, with what surrounds it (fhirchat.jiraIssue). */
export type IssueRecord = {
    /** Issue key, e.g. FHIR-48479. */
    key: string;
    title: string;
    /** Plain-text description. */
    description: string;
    type: string | null;
    priority: string | null;
    status: string | null;
    resolution: string | null;
    /** Specification the issue is raised against. */
    specification: string | null;
    /** HL7 work group. */
    work_group: string | null;
    /** How the work group resolved it; the decision text. */
    resolution_description: string | null;
    /** Vote on the resolution, e.g. "Name1/Name2: 10-0-1". */
    vote: string | null;
    vote_date: string | null;
    change_category: string | null;
    change_impact: string | null;
    related_artifacts: string | null;
    related_pages: string | null;
    related_url: string | null;
    raised_in_version: string | null;
    applied_for_version: string | null;
    reporter: string | null;
    assignee: string | null;
    created_at: string | null;
    updated_at: string | null;
    resolved_at: string | null;
    /** https://jira.hl7.org/browse/<key> */
    url: string;
    /** All comments, oldest first. */
    comments: { id: number; author: string | null; created_at: string | null; body: string }[];
    /** Issues named in related/duplicate fields; title and status are null when that issue is not mirrored. */
    linked: { kind: "related" | "duplicate" | "duplicate_voted"; key: string; title: string | null; status: string | null; resolution: string | null; url: string }[];
    /** Issues with similar title words in the same specification. */
    similar: { key: string; title: string; status: string | null; resolution: string | null; specification: string | null; score: number; url: string }[];
    /** chat.fhir.org topics that mention the issue key; discussions between people first, github/CI bot channels last. */
    discussions: { topicId: number; stream: string; topic: string; messageCount: number; participants: number; mentions: number; lastMentionAt: string | null; machineFeed: boolean; url: string }[];
    /** Further JIRA fields (ids, ballot, grouping, …) as stored. */
    [field: string]: unknown;
};
