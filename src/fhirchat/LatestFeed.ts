/** What changed recently about one subject, across the FHIR community chat and HL7 JIRA (fhirchat.latest). */
export type LatestFeed = {
    /** The query as asked. */
    query: string;
    /** Start of the window, ISO 8601. */
    since: string;
    /** Chat threads with matching messages in the window, newest match first. */
    threads: {
        /** Topic identifier; pass it to fhirchat.topic or open fhirchat.topicPage. */
        topicId: number;
        /** Channel name. */
        stream: string;
        /** Topic title. */
        topic: string;
        /** "topic" when the thread title is about the query, "mention" when the query only appears in its messages. */
        focus: "topic" | "mention";
        /** Matching messages in the window (of the hits fetched). */
        hits: number;
        /** Messages in the whole topic. */
        messageCount: number;
        /** Newest matching message, ISO 8601; for a title-only match, the newest message of the topic. */
        lastAt: string;
        /** Author of the newest matching message. */
        lastSender: string | null;
        /** Text of the newest matching message, up to 300 characters. */
        excerpt: string | null;
        /** Permalink to the newest matching message, or to the topic. */
        url: string;
    }[];
    /** JIRA issues matching the query and updated in the window, newest update first. */
    issues: {
        /** Issue key; pass it to fhirchat.jiraIssue. */
        key: string;
        /** Issue title. */
        title: string;
        /** Workflow status. */
        status: string | null;
        /** Resolution. */
        resolution: string | null;
        /** Specification. */
        specification: string | null;
        /** Last update, ISO 8601. */
        updatedAt: string | null;
        /** "title" when every query term is in the title (the issue is about it), "text" otherwise. */
        focus: "title" | "text";
        /** https://jira.hl7.org/browse/<key> */
        url: string;
    }[];
    /** Both lists merged: on-subject items first, then mentions, each newest first. */
    timeline: {
        /** ISO 8601. */
        at: string;
        /** "chat" or "jira". */
        kind: "chat" | "jira";
        /** True for a thread titled after the query or an issue with the query in its title. */
        focused: boolean;
        /** One line: #channel › topic, or KEY title [status]. */
        title: string;
        /** Topic id or issue key. */
        ref: string;
        /** Link to open it. */
        url: string;
    }[];
    /** Hit caps reached — older matches may be missing; narrow with stream, specification or days. */
    truncated: { messages: boolean; issues: boolean };
};
