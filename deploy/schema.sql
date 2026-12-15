CREATE TABLE IF NOT EXISTS days(day TEXT PRIMARY KEY, updated INTEGER NOT NULL, data TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS seen(id TEXT PRIMARY KEY, at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS impact_reviews(end_day TEXT PRIMARY KEY, data TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS quality_stamps(id TEXT PRIMARY KEY, rating TEXT NOT NULL CHECK(rating IN ('craft','solid','rework')), at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS manager_messages(
  id TEXT PRIMARY KEY,
  role TEXT NOT NULL CHECK(role IN ('user','assistant')),
  body TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'done' CHECK(status IN ('pending','processing','done','error')),
  reply_to TEXT,
  context_json TEXT,
  memory_refs_json TEXT,
  model TEXT,
  effort TEXT,
  created_at INTEGER NOT NULL,
  answered_at INTEGER
);
CREATE INDEX IF NOT EXISTS manager_messages_created ON manager_messages(created_at DESC);
