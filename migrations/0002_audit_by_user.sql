-- Counts a person's link changes for the day, for the daily write limit.
CREATE INDEX audit_user_at ON audit(user_id, at);
