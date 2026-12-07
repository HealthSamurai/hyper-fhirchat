/**
 * Local stand-in for the hypermesh hub, for testing only.
 *
 * Does exactly what Traefik + the control plane do on the mesh: mints a fresh short-lived assertion
 * (RS256, lifetime 60 s) for the person it vouches for, strips any client-supplied X-Hn-* header and
 * forwards the request to the fhirchat service. The service verifies it against this hub's JWKS and
 * accepts nothing else, so the real trust rules stay exactly as they are in production.
 *
 *   HUB_PORT     port to listen on                       (default 8791)
 *   JWKS_PORT    port the issuer/JWKS is served on        (default 8792)
 *   TARGET       fhirchat service to forward to           (default http://127.0.0.1:8790)
 *   SUB/EMAIL/NAME  the person this hub vouches for
 */
const HUB_PORT = Number(process.env.HUB_PORT ?? 8791);
const JWKS_PORT = Number(process.env.JWKS_PORT ?? 8792);
const TARGET = (process.env.TARGET ?? "http://127.0.0.1:8790").replace(/\/+$/, "");
const ISS = `http://127.0.0.1:${JWKS_PORT}`;
const AUD = process.env.AUD ?? process.env.FHIRCHAT_AUDIENCE ?? "";
if (!AUD) { console.error("devhub: set AUD (or FHIRCHAT_AUDIENCE) to the audience the service expects"); process.exit(1); }
const SUB = process.env.SUB ?? "dev-probe";
const EMAIL = process.env.EMAIL ?? "probe@fhir.local";
const NAME = process.env.NAME ?? "Fresh chat probe";

const kp = await crypto.subtle.generateKey(
    { name: "RSASSA-PKCS1-v1_5", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" },
    true, ["sign", "verify"],
);
const jwk: any = await crypto.subtle.exportKey("jwk", kp.publicKey);
jwk.kid = "devhub-1"; jwk.alg = "RS256"; jwk.use = "sig";
delete jwk.key_ops; delete jwk.ext;

Bun.serve({
    port: JWKS_PORT, hostname: "127.0.0.1",
    fetch(req) {
        const path = new URL(req.url).pathname;
        if (path === "/.well-known/openid-configuration") return Response.json({ issuer: ISS, jwks_uri: `${ISS}/jwks` });
        return Response.json({ keys: [jwk] });
    },
});

const b64 = (o: any) => Buffer.from(JSON.stringify(o)).toString("base64url");
async function assertion(): Promise<string> {
    const now = Math.floor(Date.now() / 1000);
    const head = b64({ alg: "RS256", kid: "devhub-1", typ: "JWT" });
    const payload = b64({ iss: ISS, aud: AUD, sub: SUB, email: EMAIL, name: NAME, hn_device: "devhub", iat: now, exp: now + 60 });
    const sig = await crypto.subtle.sign({ name: "RSASSA-PKCS1-v1_5" }, kp.privateKey, new TextEncoder().encode(`${head}.${payload}`));
    return `${head}.${payload}.${Buffer.from(sig).toString("base64url")}`;
}

const hub = Bun.serve({
    port: HUB_PORT, hostname: "127.0.0.1", idleTimeout: 120,
    async fetch(req) {
        const url = new URL(req.url);
        const headers = new Headers(req.headers);
        for (const name of [...headers.keys()]) if (name.toLowerCase().startsWith("x-hn-")) headers.delete(name);
        headers.set("x-hn-assertion", await assertion());
        headers.set("x-forwarded-for", "127.0.0.1");
        headers.delete("host");
        const body = req.method === "GET" || req.method === "HEAD" ? undefined : await req.arrayBuffer();
        return await fetch(TARGET + url.pathname + url.search, { method: req.method, headers, body });
    },
});

console.log(`devhub on http://127.0.0.1:${hub.port} → ${TARGET} (issuer ${ISS}, vouching for ${EMAIL})`);
