export default {
    type: "string",
    env: "FHIRCHAT_BASE_URL",
    default: "",
    title: "FHIR chat service URL",
    description: "Origin of the read-only fhirchat service, e.g. https://fhirchat.example.org or http://127.0.0.1:8787 on the machine that runs it. Required: there is no built-in default.",
};
