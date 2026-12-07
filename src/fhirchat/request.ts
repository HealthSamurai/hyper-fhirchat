/**
 * Calls one endpoint of the shared fhirchat service and returns its parsed JSON answer.
 *
 * Transport used by every other fhirchat function: resolves the service origin from the setting
 * `fhirchat.baseUrl`, sends the request and turns a non-2xx answer into an error carrying the service's own
 * message. On hypermesh the hub adds the signed `X-Hn-Assertion` header itself, so nothing has to be
 * configured; the optional setting `fhirchat.assertion` is only for a direct call that bypasses the hub.
 *
 * This is not a back door: the service applies the same read-only rules to every endpoint, so `/sql`
 * reached through here still refuses anything but one SELECT over schema `fhir`. Prefer the capability
 * functions (`fhirchat.search`, `hot`, `topic`, `message`, `person`, `streams`, `stats`, `sql`); use this
 * one only for an endpoint they do not cover yet.
 * @param opts.path Endpoint path, for example `/search` or `/mcp`.
 * @param opts.params Query parameters for a GET; for a POST the same object is sent as the JSON request body.
 * @param opts.method HTTP method. @default GET
 * @param opts.timeoutMs Abort the request after this long, in milliseconds. @default 60000 @minimum 1000 @maximum 300000
 * @param opts.caller Name shown in the error message instead of `fhirchat.request`, so a failure reads as the function the user called.
 */
export default async function (
    ctx: Context,
    _session: Session | null,
    opts: {
        /** Endpoint path, for example `/search` or `/mcp`. */
        path: string;
        /** Query parameters for a GET; for a POST the same object is sent as the JSON request body. */
        params?: Record<string, unknown>;
        /** HTTP method. @default GET */
        method?: "GET" | "POST";
        /** Abort the request after this long, in milliseconds. @default 60000 @minimum 1000 @maximum 300000 */
        timeoutMs?: number;
        /** Name shown in the error message instead of `fhirchat.request`, so a failure reads as the function the user called. */
        caller?: string;
    },
): Promise<any> {
    const who = opts.caller ?? "fhirchat.request";
    const base = String(await ctx.fns.settings.getString({
        module: "fhirchat", scopeType: "global", key: "baseUrl",
        fallback: "",
    }) ?? "").trim().replace(/\/+$/, "");
    if (!base) throw new Error(`${who}: the fhirchat service address is not set — set fhirchat.baseUrl (or FHIRCHAT_BASE_URL) to the origin of your fhirchat service`);

    const method = opts.method ?? "GET";
    const path = opts.path.startsWith("/") ? opts.path : `/${opts.path}`;
    const clean: Record<string, string> = {};
    for (const [k, v] of Object.entries(opts.params ?? {})) if (v !== undefined && v !== null && v !== "") clean[k] = String(v);

    const url = new URL(base + path);
    if (method === "GET") for (const [k, v] of Object.entries(clean)) url.searchParams.set(k, v);

    const headers: Record<string, string> = { accept: "application/json" };
    const assertion = String(await ctx.fns.settings.getString({ module: "fhirchat", scopeType: "global", key: "assertion", fallback: "" }) ?? "").trim();
    if (assertion) headers["x-hn-assertion"] = assertion;
    let body: string | undefined;
    if (method === "POST") { headers["content-type"] = "application/json"; body = JSON.stringify(opts.params ?? {}); }

    const timeoutMs = Math.max(1000, Math.min(300000, opts.timeoutMs ?? 60000));
    let res: Response;
    try {
        res = await fetch(url, { method, headers, body, signal: AbortSignal.timeout(timeoutMs) });
    } catch (e) {
        throw new Error(`${who}: cannot reach the fhirchat service at ${base} (${(e as Error).message}); fhirchat.health reports whether it is up`);
    }

    const text = await res.text();
    let data: any;
    try { data = text ? JSON.parse(text) : {}; } catch { data = { raw: text.slice(0, 500) }; }
    if (res.ok) return data;

    const detail = data?.error ?? data?.raw ?? res.statusText;
    if (res.status === 401 || res.status === 403) {
        throw new Error(`${who}: ${detail} — the service accepts only a signed X-Hn-Assertion added by the hypermesh hub; reach it through its hypermesh address, or set fhirchat.assertion for a direct call`);
    }
    throw new Error(`${who}: ${detail}`);
}
