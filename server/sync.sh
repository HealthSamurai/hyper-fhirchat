#!/usr/bin/env bash
# Mirror hyper.fhir -> fhirchat.fhir. Incremental for messages, upsert for the rest.
# Needs SRC_URL and DST_URL in the environment (never written to disk).
set -euo pipefail
: "${SRC_URL:?}" "${DST_URL:?}"
S=(psql "$SRC_URL" -v ON_ERROR_STOP=1 -q -X)
D=(psql "$DST_URL" -v ON_ERROR_STOP=1 -q -X)

start=$(date +%s)
"${D[@]}" -c "INSERT INTO fhirchat.sync_runs (started_at) VALUES (now())" >/dev/null

tmpdir=$(mktemp -d); trap 'rm -rf "$tmpdir"' EXIT
"${S[@]}" -c "\\copy (SELECT id,name,zulip_stream_id,created_at FROM fhir.zulip_streams) TO STDOUT" > "$tmpdir/streams.tsv"
"${S[@]}" -c "\\copy (SELECT id,stream_id,topic,message_count,participant_count,first_message_at,last_message_at,subject,summary,keywords,queries,alt_titles,status,last_synced_at,created_at,updated_at FROM fhir.zulip_topics) TO STDOUT" > "$tmpdir/topics.tsv"
"${S[@]}" -c "\\copy (SELECT id,sender_email,sender_full_name,avatar_url,created_at,updated_at FROM fhir.zulip_participants) TO STDOUT" > "$tmpdir/participants.tsv"
"${S[@]}" -c "\\copy (SELECT topic_id,participant_id,message_count,last_message_at FROM fhir.zulip_topic_participants) TO STDOUT" > "$tmpdir/tp.tsv"

maxid=$("${D[@]}" -tAc "SELECT coalesce(max(zulip_id),0) FROM fhir.zulip_messages")
"${S[@]}" -c "\\copy (SELECT zulip_id,stream_id,topic_id,sender_email,sender_full_name,avatar_url,content,content_text,timestamp,created_at FROM fhir.zulip_messages WHERE zulip_id > $maxid) TO STDOUT" > "$tmpdir/messages.tsv"

"${D[@]}" <<SQL
BEGIN;
CREATE TEMP TABLE s_streams (LIKE fhir.zulip_streams) ON COMMIT DROP;
CREATE TEMP TABLE s_topics (LIKE fhir.zulip_topics) ON COMMIT DROP;
CREATE TEMP TABLE s_part (LIKE fhir.zulip_participants) ON COMMIT DROP;
CREATE TEMP TABLE s_tp (LIKE fhir.zulip_topic_participants) ON COMMIT DROP;
CREATE TEMP TABLE s_msg (LIKE fhir.zulip_messages) ON COMMIT DROP;
\copy s_streams (id,name,zulip_stream_id,created_at) FROM '$tmpdir/streams.tsv'
\copy s_topics (id,stream_id,topic,message_count,participant_count,first_message_at,last_message_at,subject,summary,keywords,queries,alt_titles,status,last_synced_at,created_at,updated_at) FROM '$tmpdir/topics.tsv'
\copy s_part (id,sender_email,sender_full_name,avatar_url,created_at,updated_at) FROM '$tmpdir/participants.tsv'
\copy s_tp (topic_id,participant_id,message_count,last_message_at) FROM '$tmpdir/tp.tsv'
\copy s_msg (zulip_id,stream_id,topic_id,sender_email,sender_full_name,avatar_url,content,content_text,timestamp,created_at) FROM '$tmpdir/messages.tsv'

INSERT INTO fhir.zulip_streams SELECT * FROM s_streams
  ON CONFLICT (id) DO UPDATE SET name=excluded.name, zulip_stream_id=excluded.zulip_stream_id, created_at=excluded.created_at;

INSERT INTO fhir.zulip_topics SELECT * FROM s_topics
  ON CONFLICT (id) DO UPDATE SET stream_id=excluded.stream_id, topic=excluded.topic, message_count=excluded.message_count,
    participant_count=excluded.participant_count, first_message_at=excluded.first_message_at, last_message_at=excluded.last_message_at,
    subject=excluded.subject, summary=excluded.summary, keywords=excluded.keywords, queries=excluded.queries,
    alt_titles=excluded.alt_titles, status=excluded.status, last_synced_at=excluded.last_synced_at, updated_at=excluded.updated_at;

INSERT INTO fhir.zulip_participants SELECT * FROM s_part
  ON CONFLICT (id) DO UPDATE SET sender_email=excluded.sender_email, sender_full_name=excluded.sender_full_name,
    avatar_url=excluded.avatar_url, updated_at=excluded.updated_at;

INSERT INTO fhir.zulip_topic_participants SELECT * FROM s_tp
  ON CONFLICT (topic_id,participant_id) DO UPDATE SET message_count=excluded.message_count, last_message_at=excluded.last_message_at;
DELETE FROM fhir.zulip_topic_participants d WHERE NOT EXISTS (SELECT 1 FROM s_tp s WHERE s.topic_id=d.topic_id AND s.participant_id=d.participant_id);

INSERT INTO fhir.zulip_messages SELECT * FROM s_msg ON CONFLICT (zulip_id) DO NOTHING;

DELETE FROM fhir.zulip_topics d WHERE NOT EXISTS (SELECT 1 FROM s_topics s WHERE s.id=d.id);
DELETE FROM fhir.zulip_streams d WHERE NOT EXISTS (SELECT 1 FROM s_streams s WHERE s.id=d.id);

UPDATE fhirchat.sync_runs SET finished_at=now(), ok=true,
  rows_new=(SELECT count(*) FROM s_msg),
  detail=(SELECT 'messages='||count(*) FROM fhir.zulip_messages)
  WHERE id=(SELECT max(id) FROM fhirchat.sync_runs);
COMMIT;
SQL
echo "sync ok in $(( $(date +%s) - start ))s"
