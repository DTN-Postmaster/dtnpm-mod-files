//! Per-bundle extension metadata persistence for `dtnpm-mod-files`.
//!
//! Stores RFC 9171 Block Type 10 (Hop Count) metadata in the local
//! `files_bundle_metadata` sidecar table (referencing `files_bundles(id)` with
//! `ON DELETE CASCADE`) so `dtnpm-core`'s core schema remains untouched.

use dtnpm_core::internal_storage::InternalStorage;
use dtnpm_core::mesh_blocks::{HopCountInfo, extract_routing_extensions};
use hardy_bpv7::bundle::Bundle;
use rusqlite::{Connection, params};

/// SQL schema for `files_bundle_metadata` applied alongside `0001_files_schema.sql`.
pub const FILES_METADATA_SCHEMA_SQL: &str = include_str!("../migrations/0002_files_metadata.sql");

/// Ensures the `files_bundle_metadata` sidecar table exists on `conn`.
pub fn migrate_metadata(conn: &Connection) -> anyhow::Result<()> {
    conn.execute_batch(FILES_METADATA_SCHEMA_SQL)?;
    Ok(())
}

/// Extracts RFC 9171 Hop Count (Block Type 10) metadata from a parsed BPv7 bundle.
///
/// Returns `None` if no valid Hop Count block is present; never panics.
#[must_use]
pub fn extract_hop_count(bundle: &Bundle, raw_bundle: &[u8]) -> Option<HopCountInfo> {
    extract_routing_extensions(bundle, raw_bundle).hop_count
}

/// Persists (or clears when `None`) Hop Count metadata for `bundle_id`.
pub fn save_hop_count(
    storage: &InternalStorage,
    bundle_id: &str,
    hop_count: Option<&HopCountInfo>,
) -> anyhow::Result<()> {
    let conn_arc = storage.connection();
    let conn = conn_arc
        .lock()
        .map_err(|_| anyhow::anyhow!("Database mutex poisoned"))?;
    migrate_metadata(&conn)?;

    match hop_count {
        Some(info) => {
            let count_i64 = i64::try_from(info.count).unwrap_or(i64::MAX);
            let limit_i64 = i64::from(info.limit);
            conn.execute(
                "INSERT INTO files_bundle_metadata (bundle_id, hop_count, hop_limit)
                 VALUES (?1, ?2, ?3)
                 ON CONFLICT(bundle_id) DO UPDATE SET
                     hop_count = excluded.hop_count,
                     hop_limit = excluded.hop_limit",
                params![bundle_id, count_i64, limit_i64],
            )?;
        }
        None => {
            conn.execute(
                "DELETE FROM files_bundle_metadata WHERE bundle_id = ?1",
                params![bundle_id],
            )?;
        }
    }

    Ok(())
}

/// Loads persisted Hop Count metadata for `bundle_id`, if present.
///
/// Gracefully returns `Ok(None)` if the sidecar table has not yet been created
/// on an older or unmigrated database connection.
pub fn get_hop_count(
    storage: &InternalStorage,
    bundle_id: &str,
) -> anyhow::Result<Option<HopCountInfo>> {
    let conn_arc = storage.connection();
    let conn = conn_arc
        .lock()
        .map_err(|_| anyhow::anyhow!("Database mutex poisoned"))?;

    let row: Option<(Option<i64>, Option<i64>)> = match conn.query_row(
        "SELECT hop_count, hop_limit FROM files_bundle_metadata WHERE bundle_id = ?1",
        params![bundle_id],
        |r| Ok((r.get(0)?, r.get(1)?)),
    ) {
        Ok(val) => Some(val),
        Err(rusqlite::Error::QueryReturnedNoRows) => None,
        Err(rusqlite::Error::SqliteFailure(_, Some(ref msg))) if msg.contains("no such table") => {
            return Ok(None);
        }
        Err(e) => return Err(e.into()),
    };

    let Some((Some(raw_count), Some(raw_limit))) = row else {
        return Ok(None);
    };
    let Ok(count) = u64::try_from(raw_count) else {
        return Ok(None);
    };
    let Ok(limit) = u8::try_from(raw_limit) else {
        return Ok(None);
    };
    if limit == 0 {
        return Ok(None);
    }

    Ok(Some(HopCountInfo { count, limit }))
}

#[cfg(test)]
mod tests {
    use super::*;
    use bytes::Bytes;
    use dtnpm_core::internal_storage::FileBundleRecord;
    use hardy_bpv7::builder::Builder;
    use hardy_bpv7::creation_timestamp::CreationTimestamp;
    use hardy_bpv7::eid::Eid;
    use hardy_bpv7::hop_info::HopInfo;
    use hardy_bpv7::parse::parse;
    use std::num::NonZeroU8;
    use std::time::Duration;

    fn sample_record(id: &str, payload_path: &str) -> FileBundleRecord {
        FileBundleRecord {
            id: id.to_string(),
            source_eid: "dtn://sender/files".to_string(),
            destination_eid: "dtn://stata/files".to_string(),
            creation_timestamp: 1_700_000_000_000,
            lifetime_secs: 3600,
            expiry_timestamp: 1_700_003_600_000,
            size: 4,
            payload_path: payload_path.to_string(),
            mime_type: "application/octet-stream".to_string(),
            is_sticky: false,
            is_read: false,
            created_at: "2026-12-19T12:00:00Z".to_string(),
            auth_status: "unsigned".to_string(),
            delivery_status: None,
            delivery_reason: None,
            delivery_updated_at: None,
        }
    }

    #[test]
    fn extract_hop_count_present_and_absent() {
        let src: Eid = "dtn://f4jxq/files".parse().unwrap();
        let dst: Eid = "dtn://stata/files".parse().unwrap();

        let (_b_with, raw_with) = Builder::new(src.clone(), dst.clone())
            .with_lifetime(Duration::from_secs(3600))
            .with_hop_count(&HopInfo {
                limit: NonZeroU8::new(16).unwrap(),
                count: 3,
            })
            .with_payload(b"with-hops".to_vec().into())
            .build(CreationTimestamp::now())
            .unwrap();
        let parsed_with = parse(Bytes::from(raw_with.into_vec())).unwrap();
        assert_eq!(
            extract_hop_count(&parsed_with.bundle, &parsed_with.data),
            Some(HopCountInfo {
                count: 3,
                limit: 16,
            })
        );

        let (_b_without, raw_without) = Builder::new(src, dst)
            .with_lifetime(Duration::from_secs(3600))
            .with_payload(b"no-hops".to_vec().into())
            .build(CreationTimestamp::now())
            .unwrap();
        let parsed_without = parse(Bytes::from(raw_without.into_vec())).unwrap();
        assert_eq!(
            extract_hop_count(&parsed_without.bundle, &parsed_without.data),
            None
        );
    }

    #[test]
    fn save_get_and_cascade_delete_hop_count() {
        let storage = InternalStorage::new_in_memory().unwrap();
        let path = storage.files_dir().join("sample.bin");
        std::fs::write(&path, b"test").unwrap();

        // Reading before migration returns Ok(None) rather than erroring.
        assert_eq!(get_hop_count(&storage, "bundle-1").unwrap(), None);

        let rec = sample_record("bundle-1", path.to_str().unwrap());
        storage.insert_file_bundle(&rec).unwrap();

        let info = HopCountInfo {
            count: 2,
            limit: 10,
        };
        save_hop_count(&storage, "bundle-1", Some(&info)).unwrap();
        assert_eq!(get_hop_count(&storage, "bundle-1").unwrap(), Some(info));

        // Clearing metadata removes the row cleanly.
        save_hop_count(&storage, "bundle-1", None).unwrap();
        assert_eq!(get_hop_count(&storage, "bundle-1").unwrap(), None);

        // Re-inserting and deleting the parent file bundle cascades metadata deletion.
        let info2 = HopCountInfo { count: 0, limit: 8 };
        save_hop_count(&storage, "bundle-1", Some(&info2)).unwrap();
        assert_eq!(get_hop_count(&storage, "bundle-1").unwrap(), Some(info2));

        assert!(storage.delete_file_bundle("bundle-1").unwrap());
        assert_eq!(get_hop_count(&storage, "bundle-1").unwrap(), None);
    }
}
