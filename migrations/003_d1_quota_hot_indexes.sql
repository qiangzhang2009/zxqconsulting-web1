-- 003_d1_quota_hot_indexes: stop full-table scans that burned the account-level D1 free quota.
-- comments: public list filters status='approved' ordered by timestamp/likes (functions/api/comments.ts).
-- Partial index for "approved & not yet replied" probes (batch-reply.ts, cron-comments.ts).
-- report_* indexes: previously created per-request via ensureIndexes(); now applied once here.
-- Safe to apply repeatedly.

CREATE INDEX IF NOT EXISTS idx_comments_status_ts ON comments(status, timestamp DESC);
CREATE INDEX IF NOT EXISTS idx_comments_status_likes ON comments(status, likes DESC, timestamp DESC);
CREATE INDEX IF NOT EXISTS idx_comments_status_unreplied_ts ON comments(status, timestamp ASC)
  WHERE (replies IS NULL OR replies = '' OR replies = '[]');

CREATE INDEX IF NOT EXISTS idx_rc_report_created ON report_comments(report_id, created_at);
CREATE INDEX IF NOT EXISTS idx_rc_ip_created ON report_comments(ip_hash, created_at);
CREATE INDEX IF NOT EXISTS idx_rc_status ON report_comments(status);
CREATE INDEX IF NOT EXISTS idx_rc_report_status_created ON report_comments(report_id, status, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_ri_report_type ON report_interactions(report_id, event_type);
CREATE INDEX IF NOT EXISTS idx_ri_report_type_created ON report_interactions(report_id, event_type, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_ri_created ON report_interactions(created_at);
CREATE INDEX IF NOT EXISTS idx_ri_report_ip_type ON report_interactions(report_id, ip, event_type);
CREATE INDEX IF NOT EXISTS idx_ri_report_session_type ON report_interactions(report_id, session_id, event_type);
CREATE INDEX IF NOT EXISTS idx_ri_visitor_report ON report_interactions(visitor_id, report_id);
CREATE INDEX IF NOT EXISTS idx_ri_ip ON report_interactions(ip);
CREATE INDEX IF NOT EXISTS idx_ri_type_created ON report_interactions(event_type, created_at);

