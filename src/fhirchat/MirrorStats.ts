/** Size, freshness and layout of the FHIR community chat mirror. */
export type MirrorStats = {
    /** Where the data comes from. */
    source: string;
    /** Mirrored Zulip channels. */
    streams: number;
    /** Mirrored topics. */
    topics: number;
    /** Mirrored messages. */
    messages: number;
    /** Distinct people who wrote at least one message. */
    participants: number;
    /** Oldest mirrored message, ISO 8601. */
    oldest: string | null;
    /** Newest mirrored message, ISO 8601. */
    latest: string | null;
    /** Last synchronisation of the mirror from its source database. */
    lastSync: { at: string; ok: boolean; newMessages: number } | null;
    /** Row limits of fhirchat.sql: the default applied when no limit is given, and the maximum allowed. */
    rows: { defaultLimit: number; maxLimit: number; note: string };
    /** Traps worth knowing before querying: channel naming, the topics scope, how people are matched, how little of the curation layer is filled, what is out of scope. */
    notes: { channels: string; topicsScope: string; people: string; curated: string; scope: string };
    /** Columns of every queryable table, keyed by qualified table name. */
    schema: Record<string, string>;
};
