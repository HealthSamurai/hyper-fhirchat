-- Upgrade for a copy built with sql/03_jira.sql before 1.2.1: re-create the search vectors so that FHIRPath calls and
-- element paths are split at . () [] (a search for hasValue missed issues that only say Patient.name.hasValue()).
-- Rewrites both tables once (about a minute for 45k issues); sync.sh runs it when the old vector is still there.
ALTER TABLE fhir.jira_issues DROP COLUMN IF EXISTS tsv;
ALTER TABLE fhir.jira_issues ADD COLUMN tsv tsvector GENERATED ALWAYS AS (
  setweight(to_tsvector('english', key || ' ' || regexp_replace(coalesce(title,''), '[.()\[\]]', ' ', 'g')),'A') ||
  setweight(to_tsvector('english', regexp_replace(coalesce(resolution_description,'') || ' ' || coalesce(related_artifacts,'') || ' ' || coalesce(related_pages,''), '[.()\[\]]', ' ', 'g')),'B') ||
  setweight(to_tsvector('english', regexp_replace(left(coalesce(description,''),200000), '[.()\[\]]', ' ', 'g')),'C')
) STORED;
CREATE INDEX IF NOT EXISTS jira_issues_tsv_idx ON fhir.jira_issues USING gin (tsv);
ALTER TABLE fhir.jira_comments DROP COLUMN IF EXISTS tsv;
ALTER TABLE fhir.jira_comments ADD COLUMN tsv tsvector GENERATED ALWAYS AS (to_tsvector('english', regexp_replace(left(body,200000), '[.()\[\]]', ' ', 'g'))) STORED;
CREATE INDEX IF NOT EXISTS jira_comments_tsv_idx ON fhir.jira_comments USING gin (tsv);
