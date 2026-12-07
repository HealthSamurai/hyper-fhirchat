-- HL7 FHIR JIRA mirror in the service database (copied from the loader's schema fhir by sync.sh).
-- FHIRPath calls and element paths (Patient.name.hasValue()) are split at . () [] before indexing, the same way the
-- server splits the query; 04_jira_paths.sql upgrades a copy made before that.
-- Idempotent: safe to run again. The fhir_reader role gets SELECT through the default privileges of 02_roles.sql;
-- the GRANT at the end covers a database where those were set up after the tables existed.

CREATE TABLE IF NOT EXISTS fhir.jira_issues (
  key text PRIMARY KEY,
  jira_id bigint,
  project_key text,
  title text NOT NULL DEFAULT '',
  description text NOT NULL DEFAULT '',
  type text, priority text, status text, status_category text, resolution text,
  type_id integer, priority_id integer, status_id integer, resolution_id integer,
  assignee text, reporter text,
  created_at timestamptz, updated_at timestamptz, resolved_at timestamptz,
  watches integer,
  specification text, work_group text, change_category text, change_impact text, grouping text,
  related_artifacts text, related_pages text, related_sections text, related_url text,
  resolution_description text, raised_in_version text, applied_for_version text, selected_ballot text,
  vote text, vote_date text, duplicate_issue text, duplicate_voted_issue text, related_issues text,
  block_vote text, request_in_person text,
  ai_issue_summary text, ai_comment_summary text, ai_resolution_summary text,
  comment_count integer NOT NULL DEFAULT 0,
  synced_at timestamptz,
  tsv tsvector GENERATED ALWAYS AS (
    setweight(to_tsvector('english', key || ' ' || regexp_replace(coalesce(title,''), '[.()\[\]]', ' ', 'g')),'A') ||
    setweight(to_tsvector('english', regexp_replace(coalesce(resolution_description,'') || ' ' || coalesce(related_artifacts,'') || ' ' || coalesce(related_pages,''), '[.()\[\]]', ' ', 'g')),'B') ||
    setweight(to_tsvector('english', regexp_replace(left(coalesce(description,''),200000), '[.()\[\]]', ' ', 'g')),'C')
  ) STORED
);

CREATE TABLE IF NOT EXISTS fhir.jira_comments (
  id bigint PRIMARY KEY,
  issue_key text NOT NULL,
  author text, created_at timestamptz, body text NOT NULL DEFAULT '',
  tsv tsvector GENERATED ALWAYS AS (to_tsvector('english', regexp_replace(left(body,200000), '[.()\[\]]', ' ', 'g'))) STORED
);

CREATE TABLE IF NOT EXISTS fhir.jira_issue_links (
  issue_key text NOT NULL, related_key text NOT NULL, kind text NOT NULL,
  PRIMARY KEY (issue_key, related_key, kind)
);

CREATE TABLE IF NOT EXISTS fhir.jira_chat_links (
  issue_key text NOT NULL, message_id bigint NOT NULL, topic_id integer NOT NULL, found_at timestamptz,
  PRIMARY KEY (issue_key, message_id)
);

CREATE INDEX IF NOT EXISTS jira_issues_tsv_idx ON fhir.jira_issues USING gin (tsv);
CREATE INDEX IF NOT EXISTS jira_issues_updated_idx ON fhir.jira_issues (updated_at DESC);
CREATE INDEX IF NOT EXISTS jira_issues_spec_idx ON fhir.jira_issues (specification);
CREATE INDEX IF NOT EXISTS jira_issues_wg_idx ON fhir.jira_issues (work_group);
CREATE INDEX IF NOT EXISTS jira_comments_issue_idx ON fhir.jira_comments (issue_key, created_at);
CREATE INDEX IF NOT EXISTS jira_comments_tsv_idx ON fhir.jira_comments USING gin (tsv);
CREATE INDEX IF NOT EXISTS jira_issue_links_related_idx ON fhir.jira_issue_links (related_key);
CREATE INDEX IF NOT EXISTS jira_chat_links_topic_idx ON fhir.jira_chat_links (topic_id);

DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'fhir_reader') THEN
    GRANT SELECT ON fhir.jira_issues, fhir.jira_comments, fhir.jira_issue_links, fhir.jira_chat_links TO fhir_reader;
  END IF;
END $$;
