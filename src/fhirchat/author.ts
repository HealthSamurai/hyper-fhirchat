/**
 * Summarises one author of the public FHIR community chat: how much they wrote, where, and over which period.
 *
 * Use it to judge weight and relevance before quoting someone, or to see which channels a person actually
 * works in. Accepts an email or a full name, and distinguishes the two ways a name can be ambiguous: several
 * addresses under the *same* name are one human (339 names in the chat have more than one — one
 * person may write from five) and are summed, with `accounts` and `emails` saying what the total covers; several
 * *different* people matching the text (`Josh` matches nineteen) are refused with the candidates and their
 * volume, because quoting the wrong person's statistics is worse than an error. An exact email always wins
 * and answers for that address alone. All of it comes from the public chat — nothing private.
 * @param opts.person Email, or full name as shown in the chat (for example `Josh Mandel`). A short first name usually matches different people and returns them as an error; an email answers for that address only.
 * @param opts.limit Maximum channels listed, busiest first. @default 10 @minimum 1 @maximum 100
 */
export default async function (
    ctx: Context,
    _session: Session | null,
    opts: {
        /** Email, or full name as shown in the chat (for example `Josh Mandel`). A short first name usually matches different people and returns them as an error; an email answers for that address only. */
        person: string;
        /** Maximum channels listed, busiest first. @default 10 @minimum 1 @maximum 100 */
        limit?: number;
    },
): Promise<types.fhirchat.Profile> {
    const person = String(opts.person ?? "").trim();
    if (!person) throw new Error("fhirchat.author: person is required (email or full name)");
    return await ctx.fns.fhirchat.request({
        caller: "fhirchat.author",
        path: "/person",
        params: { person, limit: Math.max(1, Math.min(100, Math.round(opts.limit ?? 10))) },
    }) as types.fhirchat.Profile;
}
