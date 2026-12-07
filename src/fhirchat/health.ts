/**
 * Checks whether the shared FHIR chat service answers, and when its mirror was last synchronised.
 *
 * The one call that needs no identity: use it to tell "the service is down or not published" from
 * "my request was rejected". Returns `ok: false` with the transport error instead of throwing, so it is
 * safe as a first probe before the other fhirchat functions.
 */
export default async function (
    ctx: Context,
    _session: Session | null,
    _opts: {} = {},
): Promise<{ ok: boolean; baseUrl: string; lastSync: { ok: boolean; finished_at: string } | null; error?: string }> {
    const baseUrl = String(await ctx.fns.settings.getString({
        module: "fhirchat", scopeType: "global", key: "baseUrl",
        fallback: "",
    }) ?? "").trim().replace(/\/+$/, "");
    try {
        const answer = await ctx.fns.fhirchat.request({ caller: "fhirchat.health", path: "/health", timeoutMs: 10000 });
        return { ok: Boolean(answer?.ok), baseUrl, lastSync: answer?.lastSync ?? null };
    } catch (e) {
        return { ok: false, baseUrl, lastSync: null, error: (e as Error).message };
    }
}
