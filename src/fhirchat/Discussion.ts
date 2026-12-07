/** One whole discussion of the FHIR community chat. */
export type Discussion = {
    /** Topic identifier in the mirror. */
    topicId: number;
    /** Zulip channel name. */
    stream: string;
    /** Topic title as written in the chat. */
    topic: string;
    /** Curated one-line subject; null for most topics (the curation layer covers ~7%). */
    subject: string | null;
    /** Curated summary; null for most topics. */
    summary: string | null;
    /** Permalink to the topic on chat.fhir.org. */
    url: string;
    /** Same permalink, under the name every other answer uses. */
    topicUrl: string;
    /** Messages the topic has in total. */
    messageCount: number;
    /** Messages actually returned (messageCount capped by the limit). */
    returned: number;
    /** The messages, oldest first. */
    messages: {
        /** Zulip message identifier; pass it to fhirchat.post. */
        messageId: number;
        /** Display name of the author. */
        sender: string;
        /** Email of the author as recorded in the public chat. */
        senderEmail: string;
        /** When it was sent, ISO 8601. */
        at: string;
        /** Message text with Markdown already flattened. */
        text: string;
        /** Permalink that opens the chat at this message. */
        url: string;
    }[];
};
