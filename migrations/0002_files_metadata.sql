CREATE TABLE IF NOT EXISTS files_bundle_metadata (
    bundle_id TEXT PRIMARY KEY REFERENCES files_bundles(id) ON DELETE CASCADE,
    hop_count INTEGER,
    hop_limit INTEGER
);
