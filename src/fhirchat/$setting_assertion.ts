export default {
    type: "string",
    env: "FHIRCHAT_ASSERTION",
    default: "",
    title: "Portal assertion (optional)",
    description: "Short-lived signed X-Hn-Assertion to send with requests. Leave empty on hypermesh: the hub adds it. Set it only for a direct call that bypasses the hub, and never paste a long-lived token here.",
};
