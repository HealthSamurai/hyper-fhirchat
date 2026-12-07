/** One channel of the FHIR community chat with its size. */
export type Channel = {
    /** Channel name as stored; works as the `stream` filter, for example `bulk data` or `smart/health-cards`. */
    stream: string;
    /** The same channel as it appears in a chat.fhir.org URL (`bulk-data`, `smart%2Fhealth-cards`); also accepted as the `stream` filter. */
    slug: string;
    /** Topics in the channel. */
    topics: number;
    /** Messages in the channel. */
    messages: number;
    /** Newest message in the channel, ISO 8601, or null for an empty channel. */
    latest: string | null;
    /** Link to the channel on chat.fhir.org. */
    url: string;
};
