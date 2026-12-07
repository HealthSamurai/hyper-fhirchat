/** One HL7 FHIR JIRA issue matched by a text search (fhirchat.jiraSearch). */
export type IssueHit = {
    /** Issue key, e.g. FHIR-48479; pass it to fhirchat.jiraIssue. */
    key: string;
    /** Issue title. */
    title: string;
    /** Workflow status: Submitted, Triaged, Waiting for Input, Resolved - change required, Applied, Published, … */
    status: string | null;
    /** Resolution: Persuasive, Persuasive with Modification, Not Persuasive, Considered - Question answered, Unresolved, … */
    resolution: string | null;
    /** Change Request, Technical Correction, Question or Comment. */
    type: string | null;
    /** Priority as set in JIRA. */
    priority: string | null;
    /** Specification the issue is raised against, e.g. "FHIR Core (FHIR)" or "US Core (FHIR)". */
    specification: string | null;
    /** HL7 work group responsible for the specification. */
    workGroup: string | null;
    /** Last update in JIRA, ISO 8601. */
    updatedAt: string | null;
    /** Comments on the issue. */
    comments: number;
    /** Comments that matched the query. */
    commentMatches: number;
    /** Whether the query matched the issue text, its comments, or both. */
    matchedIn: "issue" | "comments" | "both";
    /** Relevance, higher is better; issues whose title holds every term score above 1. */
    score: number;
    /** Fragments of the description with matches between « and ». */
    excerpt: string;
    /** https://jira.hl7.org/browse/<key> */
    url: string;
};
