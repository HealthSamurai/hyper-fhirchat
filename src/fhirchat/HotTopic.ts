/** An active topic of the FHIR community chat with its recent-activity numbers. */
export type HotTopic = {
    /** Topic identifier in the mirror; pass it to fhirchat.topic. */
    topicId: number;
    /** Channel name as stored, with spaces. */
    stream: string;
    /** Topic title as written in the chat. */
    topic: string;
    /** Curated one-line subject; null for most topics. */
    subject: string | null;
    /** Curated summary; null for most topics. */
    summary: string | null;
    /** Permalink to the topic on chat.fhir.org. */
    url: string;
    /** Same permalink, under the name every other answer uses. */
    topicUrl: string;
    /** Messages in the whole topic, all time. */
    messageCount: number;
    /** Messages inside the requested window. */
    recentMessages: number;
    /** Distinct authors inside the requested window. */
    participants: number;
    /** Newest message inside the window, ISO 8601. */
    latest: string;
    /** Activity score: recent messages plus twice the participants. */
    score: number;
};
