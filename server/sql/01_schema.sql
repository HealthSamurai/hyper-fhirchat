-- fhirchat mirror schema: read-only copy of hyper.fhir (chat.fhir.org Zulip mirror).
-- Embeddings are not mirrored (private, large); full-text indexes are added instead.
CREATE EXTENSION IF NOT EXISTS pg_trgm;   -- similarity() and gin_trgm_ops: suggestions for unknown channels and people
CREATE SCHEMA IF NOT EXISTS fhir;

CREATE TABLE IF NOT EXISTS fhir.zulip_streams (
  id              integer PRIMARY KEY,
  name            text NOT NULL UNIQUE,
  zulip_stream_id bigint UNIQUE,
  created_at      timestamp
);

CREATE TABLE IF NOT EXISTS fhir.zulip_topics (
  id                integer PRIMARY KEY,
  stream_id         integer NOT NULL REFERENCES fhir.zulip_streams(id) ON DELETE CASCADE,
  topic             text NOT NULL,
  message_count     integer DEFAULT 0,
  participant_count integer DEFAULT 0,
  first_message_at  bigint,
  last_message_at   bigint,
  subject           text,
  summary           text,
  keywords          text[],
  queries           text[],
  alt_titles        text[],
  status            text,
  last_synced_at    timestamp,
  created_at        timestamp,
  updated_at        timestamp,
  UNIQUE (stream_id, topic)
);

CREATE TABLE IF NOT EXISTS fhir.zulip_messages (
  zulip_id         bigint PRIMARY KEY,
  stream_id        integer NOT NULL,
  topic_id         integer NOT NULL,
  sender_email     text NOT NULL,
  sender_full_name text NOT NULL,
  avatar_url       text,
  content          text NOT NULL,
  content_text     text NOT NULL,
  timestamp        bigint NOT NULL,
  created_at       timestamp
);

CREATE TABLE IF NOT EXISTS fhir.zulip_participants (
  id               integer PRIMARY KEY,
  sender_email     text NOT NULL UNIQUE,
  sender_full_name text NOT NULL,
  avatar_url       text,
  created_at       timestamp,
  updated_at       timestamp
);

CREATE TABLE IF NOT EXISTS fhir.zulip_topic_participants (
  topic_id        integer NOT NULL,
  participant_id  integer NOT NULL,
  message_count   integer NOT NULL DEFAULT 0,
  last_message_at bigint,
  PRIMARY KEY (topic_id, participant_id)
);

CREATE INDEX IF NOT EXISTS fhir_messages_topic_time_idx ON fhir.zulip_messages (topic_id, "timestamp");
CREATE INDEX IF NOT EXISTS fhir_messages_time_idx       ON fhir.zulip_messages ("timestamp" DESC);
CREATE INDEX IF NOT EXISTS fhir_messages_stream_idx     ON fhir.zulip_messages (stream_id);
CREATE INDEX IF NOT EXISTS fhir_messages_sender_idx     ON fhir.zulip_messages (sender_email);
CREATE INDEX IF NOT EXISTS fhir_messages_fts_idx        ON fhir.zulip_messages USING gin (to_tsvector('english', content_text));
CREATE INDEX IF NOT EXISTS fhir_topics_stream_idx       ON fhir.zulip_topics (stream_id);
CREATE INDEX IF NOT EXISTS fhir_topics_last_idx         ON fhir.zulip_topics (last_message_at DESC);
CREATE INDEX IF NOT EXISTS fhir_topics_trgm_idx         ON fhir.zulip_topics USING gin (topic gin_trgm_ops);
CREATE INDEX IF NOT EXISTS fhir_topics_fts_idx          ON fhir.zulip_topics USING gin (to_tsvector('english', topic || ' ' || coalesce(subject,'') || ' ' || coalesce(summary,'')));
CREATE INDEX IF NOT EXISTS fhir_tp_person_idx           ON fhir.zulip_topic_participants (participant_id);

-- Service bookkeeping (not exposed to fhir_reader).
CREATE SCHEMA IF NOT EXISTS fhirchat;

CREATE TABLE IF NOT EXISTS fhirchat.sync_runs (
  id          bigserial PRIMARY KEY,
  started_at  timestamptz NOT NULL DEFAULT now(),
  finished_at timestamptz,
  ok          boolean,
  rows_new    bigint,
  detail      text
);

CREATE TABLE IF NOT EXISTS fhirchat.query_log (
  id         bigserial PRIMARY KEY,
  at         timestamptz NOT NULL DEFAULT now(),
  subject    text,
  email      text,
  name       text,
  device     text,
  endpoint   text NOT NULL,
  sql        text,
  params     jsonb,
  rows       integer,
  ms         integer,
  ok         boolean,
  error      text,
  ip         text,
  user_agent text
);
CREATE INDEX IF NOT EXISTS fhirchat_query_log_at_idx      ON fhirchat.query_log (at DESC);
CREATE INDEX IF NOT EXISTS fhirchat_query_log_subject_idx ON fhirchat.query_log (subject, at DESC);
