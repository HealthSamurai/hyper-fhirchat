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

# HL7 FHIR JIRA (fhir.jira_*), when the loader has it. Issues and comments by synced_at since the last copy
# (a full copy the first time), links rebuilt whole (they are small). Generated tsv columns are recomputed here.
if [ "$("${S[@]}" -tAc "SELECT to_regclass('fhir.jira_issues') IS NOT NULL")" = "t" ]; then
  # DDL only when the tables are missing: an hourly no-op CREATE IF NOT EXISTS still takes locks.
  if [ "$("${D[@]}" -tAc "SELECT to_regclass('fhir.jira_chat_links') IS NOT NULL")" != "t" ]; then
    "${D[@]}" -f "$(dirname "$0")/sql/03_jira.sql" >/dev/null
  fi
  # 1.2.1: search vectors split paths at . () [] — upgrade a copy made before (marker: the old title expression).
  if [ "$("${D[@]}" -tAc "SELECT position('regexp_replace' in pg_get_expr(d.adbin, d.adrelid)) = 0 FROM pg_attrdef d JOIN pg_attribute a ON a.attrelid = d.adrelid AND a.attnum = d.adnum WHERE d.adrelid = 'fhir.jira_issues'::regclass AND a.attname = 'tsv'")" = "t" ]; then
    "${D[@]}" -f "$(dirname "$0")/sql/04_jira_paths.sql" >/dev/null
  fi
  since=$("${D[@]}" -tAc "SELECT coalesce(max(synced_at), 'epoch')::text FROM fhir.jira_issues")
  icols="key,jira_id,project_key,title,description,type,priority,status,status_category,resolution,type_id,priority_id,status_id,resolution_id,assignee,reporter,created_at,updated_at,resolved_at,watches,specification,work_group,change_category,change_impact,grouping,related_artifacts,related_pages,related_sections,related_url,resolution_description,raised_in_version,applied_for_version,selected_ballot,vote,vote_date,duplicate_issue,duplicate_voted_issue,related_issues,block_vote,request_in_person,ai_issue_summary,ai_comment_summary,ai_resolution_summary,comment_count,synced_at"
  "${S[@]}" -c "\\copy (SELECT $icols FROM fhir.jira_issues WHERE synced_at >= '$since'::timestamptz - interval '5 minutes') TO STDOUT" > "$tmpdir/jira_issues.tsv"
  "${S[@]}" -c "\\copy (SELECT c.id,c.issue_key,c.author,c.created_at,c.body FROM fhir.jira_comments c JOIN fhir.jira_issues i ON i.key=c.issue_key WHERE i.synced_at >= '$since'::timestamptz - interval '5 minutes') TO STDOUT" > "$tmpdir/jira_comments.tsv"
  "${S[@]}" -c "\\copy (SELECT issue_key,related_key,kind FROM fhir.jira_issue_links) TO STDOUT" > "$tmpdir/jira_links.tsv"
  "${S[@]}" -c "\\copy (SELECT issue_key,message_id,topic_id,found_at FROM fhir.jira_chat_links) TO STDOUT" > "$tmpdir/jira_chat.tsv"
  "${D[@]}" <<SQL
BEGIN;
CREATE TEMP TABLE s_ji AS SELECT $icols FROM fhir.jira_issues LIMIT 0;
CREATE TEMP TABLE s_jc (id bigint, issue_key text, author text, created_at timestamptz, body text);
\copy s_ji ($icols) FROM '$tmpdir/jira_issues.tsv'
\copy s_jc FROM '$tmpdir/jira_comments.tsv'
INSERT INTO fhir.jira_issues ($icols) SELECT $icols FROM s_ji
  ON CONFLICT (key) DO UPDATE SET ($icols) = (SELECT $(echo "$icols" | sed 's/[a-z_]*/EXCLUDED.&/g'));
INSERT INTO fhir.jira_comments (id,issue_key,author,created_at,body) SELECT * FROM s_jc
  ON CONFLICT (id) DO UPDATE SET issue_key=EXCLUDED.issue_key, author=EXCLUDED.author, created_at=EXCLUDED.created_at, body=EXCLUDED.body;
TRUNCATE fhir.jira_issue_links;
\copy fhir.jira_issue_links (issue_key,related_key,kind) FROM '$tmpdir/jira_links.tsv'
TRUNCATE fhir.jira_chat_links;
\copy fhir.jira_chat_links (issue_key,message_id,topic_id,found_at) FROM '$tmpdir/jira_chat.tsv'
UPDATE fhirchat.sync_runs SET detail = coalesce(detail,'') || ' jira_issues=' || (SELECT count(*) FROM s_ji)
  WHERE id=(SELECT max(id) FROM fhirchat.sync_runs);
COMMIT;
SQL
fi
echo "sync ok in $(( $(date +%s) - start ))s"
