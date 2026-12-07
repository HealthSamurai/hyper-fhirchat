/** One matching message of the FHIR community chat, with the topic it belongs to. */
export type Hit = {
    /** Topic identifier in the mirror; pass it to fhirchat.topic to read the whole discussion. */
    topicId: number;
    /** Channel name as stored, with spaces, for example `bulk data`. */
    stream: string;
    /** Topic title as written in the chat. */
    topic: string;
    /** Curated one-line subject; null for most topics (the curation layer covers ~7%). */
    subject: string | null;
    /** Curated summary; null for most topics. */
    summary: string | null;
    /** Messages in the whole topic. */
    messageCount: number;
    /** Zulip message identifier of this hit; pass it to fhirchat.post. */
    messageId: number;
    /** Display name of the author. */
    sender: string;
    /** Email of the author as recorded in the public chat. */
    senderEmail: string;
    /** When the message was sent, ISO 8601. */
    at: string;
    /** First 600 characters of the message text. */
    excerpt: string;
    /** Permalink to this exact message on chat.fhir.org. */
    url: string;
    /** Permalink to the whole topic. */
    topicUrl: string;
    /** Relevance rank the service assigned, higher is better. */
    rank: number;
};
