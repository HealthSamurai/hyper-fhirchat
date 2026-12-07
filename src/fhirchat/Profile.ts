/** Activity of one author in the public FHIR community chat. */
export type Profile = {
    /** Full name as shown in the chat. */
    name: string;
    /** Their main address — the one with the most messages when they have several. */
    email: string;
    /** How many addresses in the chat belong to this name; the totals below are summed over all of them. */
    accounts: number;
    /** Every address the figures were summed over, busiest first. */
    emails: string[];
    /** Messages they wrote in total. */
    messages: number;
    /** Topics they took part in. */
    topics: number;
    /** Their first message, ISO 8601. */
    firstAt: string | null;
    /** Their newest message, ISO 8601. */
    lastAt: string | null;
    /** Where they write, busiest channel first. */
    streams: { stream: string; messages: number }[];
};
