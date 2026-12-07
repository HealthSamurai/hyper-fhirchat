/**
 * Reads one post of the public FHIR community chat by its message identifier, with a permalink to that exact post.
 *
 * Use it after `fhirchat.search` when one hit is the answer and the whole topic is not needed: the excerpt a
 * search returns is cut at 600 characters, this gives the full text (both flattened and original Markdown)
 * plus the author, the topic it belongs to and a link that opens the chat at that post — the link to quote.
 * Fails with a clear 404 when no message has that identifier.
 * @param opts.messageId Zulip message identifier, as returned in `messageId` by fhirchat.search.
 */
export default async function (
    ctx: Context,
    _session: Session | null,
    opts: {
        /** Zulip message identifier, as returned in `messageId` by fhirchat.search. */
        messageId: number;
    },
): Promise<types.fhirchat.ChatMessage> {
    const messageId = Math.round(Number(opts.messageId ?? 0));
    if (!messageId) throw new Error("fhirchat.post: messageId is required");
    return await ctx.fns.fhirchat.request({
        caller: "fhirchat.post", path: "/message", params: { messageId },
    }) as types.fhirchat.ChatMessage;
}
