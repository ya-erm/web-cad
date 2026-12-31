CREATE TABLE webcad_activity (
  actor Utf8 NOT NULL,
  payload Utf8 NOT NULL,
  expires_at Timestamp,
  PRIMARY KEY (actor)
) WITH (TTL = Interval("PT0S") ON expires_at);
