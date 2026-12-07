/** One topic of the FHIR community chat matched by its title, subject or summary. */
export type TopicHit = {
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
    /** Messages in the topic. */
    messageCount: number;
    /** Distinct authors in the topic. */
    participants: number;
    /** How many messages inside this topic matched the query; 0 when only the title matched. */
    matchedMessages: number;
    /** Where the match came from, so a hit with no matching message is explained rather than puzzling. */
    matchedIn: "title" | "messages" | "both";
    /** True for a github/CI mirror channel where one bot wrote over 90% of everything; such hits are ranked down. */
    machineFeed: boolean;
    /** Newest message in the topic, ISO 8601. */
    latest: string | null;
    /** Permalink to the topic on chat.fhir.org. */
    url: string;
    /** Same permalink, under the name every other answer uses. */
    topicUrl: string;
    /** Relevance rank, higher is better. */
    rank: number;
};
