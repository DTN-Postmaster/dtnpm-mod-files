//! REST handlers for the `files` service (BUNDLE_LIST view).

use std::path::{Component, Path, PathBuf};

use axum::Json;
use axum::extract::{Path as AxumPath, State};
use axum::http::{HeaderMap, StatusCode};
use axum::response::IntoResponse;
use dtnpm_core::bundle_inspector::format_hex_dump;
use dtnpm_core::secure_fs::open_regular_nofollow;
use dtnpm_web_core::ModuleContext as AppState;
use serde_json::json;
use tracing::{error, info, warn};

/// Maximum payload bytes read into memory for UTF-8 text/JSON previews (64 KiB).
const MAX_TEXT_PREVIEW_BYTES: usize = 64 * 1024;

/// Maximum payload bytes read into memory for binary hex dumps (4 KiB, matching `bundle_inspector`).
const MAX_HEX_DUMP_BYTES: usize = 4 * 1024;

/// Helper for Axum 500 responses.
fn internal_error<E: std::fmt::Display>(err: E) -> (StatusCode, Json<serde_json::Value>) {
    error!(error = %err, "Files API internal error");
    (
        StatusCode::INTERNAL_SERVER_ERROR,
        Json(json!({ "error": "Internal server error" })),
    )
}

/// Classification of a stored payload path after containment and symlink checks.
enum SafePayloadPath {
    /// Regular file strictly inside the station's `files_dir`.
    Valid(PathBuf),
    /// Target file does not exist on disk.
    Missing,
    /// Path traverses outside `files_dir`, is a symlink, or is not a regular file.
    Unsafe,
}

/// Validates that `raw_path` refers to an existing regular file strictly inside `files_dir`
/// without `..` traversal components or symlink escapes.
async fn resolve_safe_payload_path(files_dir: &Path, raw_path: &str) -> SafePayloadPath {
    let candidate = Path::new(raw_path);
    if raw_path.is_empty()
        || candidate
            .components()
            .any(|c| matches!(c, Component::ParentDir))
    {
        return SafePayloadPath::Unsafe;
    }

    let sym_meta = match tokio::fs::symlink_metadata(candidate).await {
        Ok(meta) => meta,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return SafePayloadPath::Missing,
        Err(_) => return SafePayloadPath::Unsafe,
    };
    if sym_meta.file_type().is_symlink() || !sym_meta.is_file() {
        return SafePayloadPath::Unsafe;
    }

    let Ok(canonical_dir) = tokio::fs::canonicalize(files_dir).await else {
        return SafePayloadPath::Missing;
    };
    let Ok(canonical_path) = tokio::fs::canonicalize(candidate).await else {
        return SafePayloadPath::Missing;
    };

    if !canonical_path.starts_with(&canonical_dir) || canonical_path == canonical_dir {
        return SafePayloadPath::Unsafe;
    }

    SafePayloadPath::Valid(canonical_path)
}

/// Reads at most `max_bytes` from a regular, non-symlink file without blocking on FIFOs
/// and reports whether additional bytes exist beyond the cap (`truncated == true`).
async fn read_bounded_prefix(path: &Path, max_bytes: usize) -> std::io::Result<(Vec<u8>, bool)> {
    let path_owned = path.to_path_buf();
    tokio::task::spawn_blocking(move || {
        use std::io::Read;

        let file = open_regular_nofollow(&path_owned)?;
        let meta = file.metadata()?;
        let probe_limit = max_bytes.saturating_add(1);
        let initial_cap = usize::try_from(meta.len())
            .unwrap_or(probe_limit)
            .min(probe_limit);
        let mut buffer = Vec::with_capacity(initial_cap);
        let mut take = file.take(probe_limit as u64);
        take.read_to_end(&mut buffer)?;

        let truncated = buffer.len() > max_bytes;
        if truncated {
            buffer.truncate(max_bytes);
        }
        Ok((buffer, truncated))
    })
    .await
    .map_err(|e| std::io::Error::other(format!("payload preview task failed: {e}")))?
}

fn mime_essence(mime: &str) -> String {
    mime.split(';')
        .next()
        .unwrap_or("")
        .trim()
        .to_ascii_lowercase()
}

fn is_text_preview_mime(mime: &str) -> bool {
    let essence = mime_essence(mime);
    essence.starts_with("text/")
        || essence == "application/json"
        || essence == "application/senml+json"
}

fn is_inline_media_mime(mime: &str) -> bool {
    let essence = mime_essence(mime);
    essence.starts_with("image/") || essence.starts_with("audio/") || essence.starts_with("video/")
}

/// GET /api/files/v1 - Lists all received file bundles.
pub async fn list_files(State(state): State<AppState>) -> impl IntoResponse {
    match state.internal_storage.list_file_bundles() {
        Ok(list) => (StatusCode::OK, Json(list)).into_response(),
        Err(e) => internal_error(e).into_response(),
    }
}

/// GET /api/files/v1/{id} - Gets file bundle metadata, text preview or bounded binary hex dump.
pub async fn get_file_details(
    State(state): State<AppState>,
    AxumPath(id): AxumPath<String>,
) -> impl IntoResponse {
    match state.internal_storage.get_file_bundle(&id) {
        Ok(Some(mut record)) => {
            let mut preview = None;
            let mut hex_dump = None;
            let mut hex_dump_truncated = false;
            let mut file_missing = false;

            match resolve_safe_payload_path(
                state.internal_storage.files_dir(),
                &record.payload_path,
            )
            .await
            {
                SafePayloadPath::Valid(safe_path) => {
                    if is_text_preview_mime(&record.mime_type) {
                        match read_bounded_prefix(&safe_path, MAX_TEXT_PREVIEW_BYTES).await {
                            Ok((buffer, truncated)) => {
                                preview = Some(String::from_utf8_lossy(&buffer).into_owned());
                                if !buffer.is_empty() {
                                    let hex_len = buffer.len().min(MAX_HEX_DUMP_BYTES);
                                    hex_dump = Some(format_hex_dump(&buffer[..hex_len]));
                                    hex_dump_truncated =
                                        truncated || buffer.len() > MAX_HEX_DUMP_BYTES;
                                }
                            }
                            Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
                                file_missing = true;
                            }
                            Err(e) => {
                                warn!(bundle_id = %id, "Failed to read text payload preview: {e}");
                            }
                        }
                    } else if !is_inline_media_mime(&record.mime_type) {
                        match read_bounded_prefix(&safe_path, MAX_HEX_DUMP_BYTES).await {
                            Ok((buffer, truncated)) => {
                                if !buffer.is_empty() {
                                    hex_dump = Some(format_hex_dump(&buffer));
                                    hex_dump_truncated = truncated;
                                }
                            }
                            Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
                                file_missing = true;
                            }
                            Err(e) => {
                                warn!(bundle_id = %id, "Failed to read binary payload hex dump: {e}");
                            }
                        }
                    }
                }
                SafePayloadPath::Missing => {
                    file_missing = true;
                }
                SafePayloadPath::Unsafe => {
                    warn!(
                        bundle_id = %id,
                        "Rejecting payload inspection outside files storage directory or via symlink"
                    );
                    file_missing = true;
                }
            }

            let hop_count = match crate::metadata::get_hop_count(&state.internal_storage, &id) {
                Ok(hc) => hc,
                Err(e) => {
                    warn!(bundle_id = %id, "Failed to read hop count metadata: {e}");
                    None
                }
            };

            // Mark read automatically on detail view
            let _ = state.internal_storage.mark_file_read(&id);
            record.is_read = true;

            (
                StatusCode::OK,
                Json(json!({
                    "bundle": record,
                    "payload_preview": preview,
                    "hex_dump": hex_dump,
                    "hex_dump_truncated": hex_dump_truncated,
                    "hop_count": hop_count,
                    "file_missing": file_missing,
                })),
            )
                .into_response()
        }
        Ok(None) => (
            StatusCode::NOT_FOUND,
            Json(json!({ "error": "Bundle not found" })),
        )
            .into_response(),
        Err(e) => internal_error(e).into_response(),
    }
}

#[derive(Debug, serde::Deserialize)]
pub struct DownloadQuery {
    pub download: Option<bool>,
}

/// GET /api/files/v1/{id}/payload - Streams or downloads the raw payload file.
pub async fn download_file_payload(
    State(state): State<AppState>,
    AxumPath(id): AxumPath<String>,
    axum::extract::Query(query): axum::extract::Query<DownloadQuery>,
    req_headers: HeaderMap,
) -> impl IntoResponse {
    let record = match state.internal_storage.get_file_bundle(&id) {
        Ok(Some(r)) => r,
        Ok(None) => {
            return (
                StatusCode::NOT_FOUND,
                Json(json!({ "error": "Bundle not found" })),
            )
                .into_response();
        }
        Err(e) => return internal_error(e).into_response(),
    };

    let safe_path =
        match resolve_safe_payload_path(state.internal_storage.files_dir(), &record.payload_path)
            .await
        {
            SafePayloadPath::Valid(p) => p,
            SafePayloadPath::Missing => {
                return (
                    StatusCode::NOT_FOUND,
                    Json(json!({ "error": "Payload file is missing on station storage" })),
                )
                    .into_response();
            }
            SafePayloadPath::Unsafe => {
                warn!(
                    bundle_id = %id,
                    "Rejecting payload download outside files storage directory or via symlink"
                );
                return (
                    StatusCode::FORBIDDEN,
                    Json(json!({ "error": "Payload path is outside station storage directory" })),
                )
                    .into_response();
            }
        };

    let filename = safe_path
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("dtn_payload.bin");

    dtnpm_web_core::routes::serve_payload_file_with_range(
        &safe_path,
        &record.mime_type,
        filename,
        query.download.unwrap_or(false),
        &req_headers,
    )
    .await
}

/// POST /api/files/v1/{id}/sticky - Toggles the sticky retention flag for a file bundle.
pub async fn toggle_file_sticky(
    State(state): State<AppState>,
    AxumPath(id): AxumPath<String>,
) -> impl IntoResponse {
    match state.internal_storage.toggle_file_sticky(&id) {
        Ok(is_sticky) => (
            StatusCode::OK,
            Json(json!({ "id": id, "is_sticky": is_sticky })),
        )
            .into_response(),
        Err(e) => (
            StatusCode::NOT_FOUND,
            Json(json!({ "error": e.to_string() })),
        )
            .into_response(),
    }
}

/// POST /api/files/v1/{id}/read - Marks a file bundle as read.
pub async fn mark_file_read(
    State(state): State<AppState>,
    AxumPath(id): AxumPath<String>,
) -> impl IntoResponse {
    match state.internal_storage.mark_file_read(&id) {
        Ok(()) => (StatusCode::OK, Json(json!({ "status": "ok", "id": id }))).into_response(),
        Err(e) => internal_error(e).into_response(),
    }
}

/// DELETE /api/files/v1/{id} - Deletes a file bundle and removes its payload.
pub async fn delete_file_bundle(
    State(state): State<AppState>,
    AxumPath(id): AxumPath<String>,
) -> impl IntoResponse {
    match state.internal_storage.delete_file_bundle(&id) {
        Ok(true) => {
            info!("Deleted file bundle {}", id);
            (
                StatusCode::OK,
                Json(json!({ "status": "deleted", "id": id })),
            )
                .into_response()
        }
        Ok(false) => (
            StatusCode::NOT_FOUND,
            Json(json!({ "error": "Bundle not found" })),
        )
            .into_response(),
        Err(e) => internal_error(e).into_response(),
    }
}

/// GET /api/files/v1/unread - Returns unread count.
pub async fn get_unread_count(State(state): State<AppState>) -> impl IntoResponse {
    match state.internal_storage.count_unread_files() {
        Ok(count) => (
            StatusCode::OK,
            Json(json!({ "unread": count, "unread_count": count })),
        )
            .into_response(),
        Err(e) => internal_error(e).into_response(),
    }
}
