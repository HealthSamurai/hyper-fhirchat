/** One message of the FHIR community chat with its full text and permalink. */
export type ChatMessage = {
    /** Zulip message identifier. */
    messageId: number;
    /** Topic the message belongs to; pass it to fhirchat.topic for the whole discussion. */
    topicId: number;
    /** Channel name as stored, with spaces. */
    stream: string;
    /** Topic title as written in the chat. */
    topic: string;
    /** Display name of the author. */
    sender: string;
    /** Email of the author as recorded in the public chat. */
    senderEmail: string;
    /** When it was sent, ISO 8601. */
    at: string;
    /** Message text with Markdown flattened — the form to read and quote. */
    text: string;
    /** Original Markdown as posted. */
    markdown: string;
    /** Permalink that opens the chat at this message. */
    url: string;
    /** Permalink to the whole topic. */
    topicUrl: string;
};
