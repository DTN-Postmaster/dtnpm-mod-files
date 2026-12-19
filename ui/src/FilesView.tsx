import { h } from 'preact';
import { useState, useEffect } from 'preact/hooks';
import { renderMarkdown } from '@dtnpm/web-core-ui/utils/markdown';
import { sanitizeAudioMimeType } from '@dtnpm/web-core-ui/utils/audio';
import { SecurityBadge } from '@dtnpm/web-core-ui/components/SecurityBadge';
import { Icon } from '@dtnpm/web-core-ui/components/Icon';

export interface FileBundleRecord {
  id: string;
  source_eid: string;
  destination_eid: string;
  creation_timestamp: number;
  lifetime_secs: number;
  expiry_timestamp: number;
  size: number;
  payload_path: string;
  mime_type: string;
  is_sticky: boolean;
  is_read: boolean;
  created_at: string;
  auth_status?: string;
  delivery_status?: string;
  delivery_reason?: number;
  delivery_updated_at?: number;
}

export interface FileHopCount {
  count: number;
  limit: number;
}

export interface FileDetailResponse {
  bundle: FileBundleRecord;
  payload_preview?: string | null;
  hex_dump?: string | null;
  hex_dump_truncated?: boolean;
  hop_count?: FileHopCount | null;
  file_missing: boolean;
}

interface FilesViewProps {
  stationNodeId?: string;
  stationCallsign?: string;
  selectedBundleId?: string | null;
  onSelectBundle?: (id: string | null) => void;
  onReply?: (sourceEid: string) => void;
  onUnreadChange?: (unread: number) => void;
}

// Format byte sizes into readable units
function formatBytes(bytes: number): string {
  if (bytes === 0) return '0 B';
  const k = 1024;
  const sizes = ['B', 'KB', 'MB', 'GB'];
  const i = Math.floor(Math.log(bytes) / Math.log(k));
  return `${parseFloat((bytes / Math.pow(k, i)).toFixed(1))} ${sizes[i]}`;
}

// Format UTC timestamp
function formatDate(isoStr: string | number): string {
  try {
    const d = typeof isoStr === 'number' ? new Date(isoStr) : new Date(isoStr);
    if (isNaN(d.getTime())) return '';
    return `${d.toISOString().replace('T', ' ').slice(0, 16)} UTC`;
  } catch {
    return '';
  }
}

export function FilesView({
  stationNodeId = 'dtn://station/',
  stationCallsign,
  selectedBundleId,
  onSelectBundle,
  onReply,
  onUnreadChange,
}: FilesViewProps) {
  const filesEndpoint = `${(stationNodeId || (stationCallsign ? `dtn://${stationCallsign.toLowerCase()}/` : 'dtn://station/')).replace(/\/+$/, '')}/files`;
  const [bundles, setBundles] = useState<FileBundleRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [searchFilter, setSearchFilter] = useState('');

  // Selected bundle detail state
  const [detailData, setDetailData] = useState<FileDetailResponse | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [copiedId, setCopiedId] = useState(false);
  const [copiedHex, setCopiedHex] = useState(false);

  // Fetch list of file bundles
  const fetchBundles = async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await fetch('/api/files/v1');
      if (!res.ok) {
        throw new Error(`Failed to load file bundles: HTTP ${res.status}`);
      }
      const data = await res.json();
      if (Array.isArray(data)) {
        setBundles(data);

        const unread = data.filter((b) => !b.is_read).length;
        if (onUnreadChange) {
          onUnreadChange(unread);
        }
      }
    } catch (e: any) {
      setError(e.message || 'Error loading files');
    } finally {
      setLoading(false);
    }
  };

  // Fetch single bundle detail
  const fetchDetail = async (id: string, isCancelled?: () => boolean) => {
    setDetailLoading(true);
    try {
      const res = await fetch(`/api/files/v1/${encodeURIComponent(id)}`);
      if (!res.ok) {
        throw new Error(`Bundle not found (HTTP ${res.status})`);
      }
      const data: FileDetailResponse = await res.json();
      if (isCancelled?.()) return;
      setDetailData(data);

      // Update read status in local list
      setBundles((prev) => {
        const next = prev.map((b) => (b.id === id ? { ...b, is_read: true } : b));
        if (onUnreadChange) {
          onUnreadChange(next.filter((b) => !b.is_read).length);
        }
        return next;
      });
    } catch (e: any) {
      if (!isCancelled?.()) {
        setError(e.message);
      }
    } finally {
      if (!isCancelled?.()) {
        setDetailLoading(false);
      }
    }
  };

  // Toggle sticky
  const handleToggleSticky = async (id: string, e?: Event) => {
    if (e) e.stopPropagation();
    try {
      const res = await fetch(`/api/files/v1/${encodeURIComponent(id)}/sticky`, {
        method: 'POST',
      });
      if (res.ok) {
        const json = await res.json();
        const nextSticky = json.is_sticky;

        setBundles((prev) =>
          prev.map((b) => (b.id === id ? { ...b, is_sticky: nextSticky } : b))
        );

        if (detailData && detailData.bundle.id === id) {
          setDetailData({
            ...detailData,
            bundle: { ...detailData.bundle, is_sticky: nextSticky },
          });
        }
      }
    } catch (err) {
      console.error('Failed to toggle sticky', err);
    }
  };

  // Delete bundle
  const handleDelete = async (id: string, e?: Event) => {
    if (e) e.stopPropagation();
    if (!window.confirm('Are you sure you want to delete this bundle and its payload file?')) {
      return;
    }

    try {
      const res = await fetch(`/api/files/v1/${encodeURIComponent(id)}`, {
        method: 'DELETE',
      });
      if (res.ok) {
        setBundles((prev) => prev.filter((b) => b.id !== id));
        if (selectedBundleId === id) {
          if (onSelectBundle) onSelectBundle(null);
        }
      }
    } catch (err) {
      console.error('Failed to delete file bundle', err);
    }
  };

  // Initial load
  useEffect(() => {
    fetchBundles();
  }, []);

  // When selectedBundleId prop changes
  useEffect(() => {
    let cancelled = false;
    setCopiedId(false);
    setCopiedHex(false);
    if (selectedBundleId) {
      fetchDetail(selectedBundleId, () => cancelled);
    } else {
      setDetailData(null);
    }
    return () => {
      cancelled = true;
    };
  }, [selectedBundleId]);

  // Copy bundle ID helper
  const copyBundleId = (id: string) => {
    if (navigator.clipboard) {
      navigator.clipboard.writeText(id).catch(() => {});
    }
    setCopiedId(true);
    setTimeout(() => setCopiedId(false), 2000);
  };

  // Copy hex dump helper
  const copyHexDump = (hex: string) => {
    if (navigator.clipboard) {
      navigator.clipboard.writeText(hex).catch(() => {});
    }
    setCopiedHex(true);
    setTimeout(() => setCopiedHex(false), 2000);
  };

  const detailPayloadUrl = detailData
    ? `/api/files/v1/${encodeURIComponent(detailData.bundle.id)}/payload`
    : '';
  const detailMimeNormalized = detailData
    ? (detailData.bundle.mime_type || '').trim().toLowerCase()
    : '';
  const detailAudioMimeType = detailData
    ? sanitizeAudioMimeType(detailData.bundle.mime_type)
    : null;
  const isDetailImage = detailMimeNormalized.startsWith('image/');
  const isDetailVideo = detailMimeNormalized.startsWith('video/');
  const isDetailAudio = detailMimeNormalized.startsWith('audio/');

  // Filtered list
  const filtered = bundles.filter((b) => {
    const q = searchFilter.toLowerCase();
    return (
      b.source_eid.toLowerCase().includes(q) ||
      b.destination_eid.toLowerCase().includes(q) ||
      b.mime_type.toLowerCase().includes(q) ||
      b.id.toLowerCase().includes(q)
    );
  });

  return (
    <div class="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-6">
      {/* =========================================================================
          LEVEL 2: BUNDLE DETAILS VIEW
          ========================================================================= */}
      {selectedBundleId && detailData ? (
        <div class="space-y-6">
          {/* Top Bar with Back & Actions */}
          <div class="flex flex-col sm:flex-row sm:items-center justify-between gap-4 bg-white dark:bg-slate-800 p-4 sm:p-5 rounded-2xl shadow-sm border border-slate-200 dark:border-slate-700">
            <button
              onClick={() => {
                if (onSelectBundle) onSelectBundle(null);
              }}
              class="inline-flex items-center space-x-2 text-sm font-semibold text-emerald-600 hover:text-emerald-500 dark:text-emerald-400"
            >
              <span>←</span>
              <span>Back to Files List</span>
            </button>

            {/* Actions Toolbar */}
            <div class="flex items-center flex-wrap gap-2">
              {/* Toggle Sticky */}
              <button
                onClick={() => handleToggleSticky(detailData.bundle.id)}
                class={`px-3 py-1.5 text-xs font-semibold rounded-xl border flex items-center space-x-1.5 transition ${
                  detailData.bundle.is_sticky
                    ? 'bg-amber-50 dark:bg-amber-950/50 border-amber-300 dark:border-amber-700 text-amber-700 dark:text-amber-300'
                    : 'border-slate-200 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-200'
                }`}
                title={detailData.bundle.is_sticky ? 'Unpin from station retention' : 'Pin to protect against lifetime expiration'}
              >
                <Icon name="pin" size={14} />
                <span>{detailData.bundle.is_sticky ? 'Sticky (Protected)' : 'Make Sticky'}</span>
              </button>

              {/* Download */}
              <a
                href={`/api/files/v1/${encodeURIComponent(detailData.bundle.id)}/payload?download=true`}
                download
                class="px-3 py-1.5 text-xs font-semibold rounded-xl bg-slate-100 hover:bg-slate-200 dark:bg-slate-700 dark:hover:bg-slate-600 text-slate-800 dark:text-white flex items-center space-x-1.5 transition"
              >
                <Icon name="download" size={14} />
                <span>Download ({formatBytes(detailData.bundle.size)})</span>
              </a>

              {/* Reply */}
              {onReply && (
                <button
                  onClick={() => onReply(detailData.bundle.source_eid)}
                  class="px-3 py-1.5 text-xs font-semibold rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white flex items-center space-x-1.5 shadow-sm transition"
                >
                  <Icon name="reply" size={14} />
                  <span>Reply</span>
                </button>
              )}

              {/* Delete */}
              <button
                onClick={() => handleDelete(detailData.bundle.id)}
                class="px-3 py-1.5 text-xs font-semibold rounded-xl bg-red-50 hover:bg-red-100 dark:bg-red-950/40 text-red-600 dark:text-red-400 border border-red-200 dark:border-red-800 flex items-center space-x-1 transition"
              >
                <Icon name="trash-2" size={14} />
                <span>Delete</span>
              </button>
            </div>
          </div>

          {/* Missing file alert */}
          {detailData.file_missing && (
            <div class="p-3.5 rounded-xl bg-amber-50 dark:bg-amber-950/50 border border-amber-200 dark:border-amber-800 text-xs text-amber-700 dark:text-amber-300 flex items-center space-x-2">
              <Icon name="alert-triangle" size={16} className="text-amber-500" />
              <span>The payload file is missing from station storage. Download and preview may be unavailable.</span>
            </div>
          )}

          {/* Bundle Headers Information Grid */}
          <div class="bg-white dark:bg-slate-800 rounded-2xl shadow-sm border border-slate-200 dark:border-slate-700 p-5">
            <h3 class="text-sm font-semibold text-slate-700 dark:text-slate-200 mb-4 flex items-center space-x-1.5">
              <Icon name="file-text" size={14} className="text-slate-400" />
              <span>Bundle Headers</span>
            </h3>

            <div class="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4 text-xs">
              <div>
                <span class="text-slate-400 block mb-0.5 font-medium">Bundle ID</span>
                <div class="flex items-center space-x-1 font-mono text-slate-900 dark:text-white">
                  <span class="truncate">{detailData.bundle.id}</span>
                  <button
                    onClick={() => copyBundleId(detailData.bundle.id)}
                    class="p-1 text-slate-400 hover:text-slate-600 dark:hover:text-white rounded"
                    title="Copy full Bundle ID"
                  >
                    <Icon name={copiedId ? 'check' : 'copy'} size={13} />
                  </button>
                </div>
              </div>

              <div>
                <span class="text-slate-400 block mb-0.5 font-medium">Source EID</span>
                <span class="font-mono text-emerald-600 dark:text-emerald-400 font-bold break-all">
                  {detailData.bundle.source_eid}
                </span>
              </div>

              <div>
                <span class="text-slate-400 block mb-0.5 font-medium">Destination EID</span>
                <span class="font-mono text-slate-800 dark:text-slate-200 break-all">
                  {detailData.bundle.destination_eid}
                </span>
              </div>

              <div>
                <span class="text-slate-400 block mb-0.5 font-medium">Creation Date</span>
                <span class="text-slate-800 dark:text-slate-200">
                  {formatDate(detailData.bundle.created_at)}
                </span>
              </div>

              <div>
                <span class="text-slate-400 block mb-0.5 font-medium">Lifetime / Expiry</span>
                <span class="text-slate-800 dark:text-slate-200">
                  {detailData.bundle.lifetime_secs}s (
                  {detailData.bundle.expiry_timestamp > 0 &&
                  detailData.bundle.expiry_timestamp <= Date.now() ? (
                    <span
                      class="text-amber-600 dark:text-amber-400 font-semibold cursor-help"
                      title="Retained under station storage quota"
                    >
                      <span class="inline-flex items-center gap-1"><Icon name="clock" size={12} /> Expired on {formatDate(detailData.bundle.expiry_timestamp)}</span>
                    </span>
                  ) : (
                    `expires: ${formatDate(detailData.bundle.expiry_timestamp)}`
                  )}
                  )
                </span>
              </div>

              <div>
                <span class="text-slate-400 block mb-0.5 font-medium">MIME Type & Size</span>
                <span class="inline-flex items-center space-x-2">
                  <span class="px-2 py-0.5 rounded-full bg-slate-100 dark:bg-slate-700 text-slate-800 dark:text-slate-200 font-semibold font-mono text-[10px]">
                    {detailData.bundle.mime_type}
                  </span>
                  <span class="text-slate-500 font-medium">
                    {formatBytes(detailData.bundle.size)}
                  </span>
                </span>
              </div>

              <div>
                <span class="text-slate-400 block mb-0.5 font-medium">BPSec Authentication</span>
                <SecurityBadge status={detailData.bundle.auth_status} showLabel={true} />
              </div>

              {detailData.hop_count && (
                <div>
                  <span class="text-slate-400 block mb-0.5 font-medium">Hop Count</span>
                  <span
                    data-testid="file-hop-count"
                    class="font-mono text-slate-800 dark:text-slate-200"
                  >
                    {detailData.hop_count.count} / {detailData.hop_count.limit}
                  </span>
                </div>
              )}
            </div>
          </div>

          {/* Payload Content Viewer */}
          <div class="bg-white dark:bg-slate-800 rounded-2xl shadow-sm border border-slate-200 dark:border-slate-700 p-5">
            <h3 class="text-sm font-semibold text-slate-700 dark:text-slate-200 mb-4 flex items-center space-x-1.5">
              <Icon name="eye" size={14} className="text-slate-400" />
              <span>Payload Content</span>
            </h3>

            {detailLoading ? (
              <div class="py-12 text-center text-slate-400 text-sm">
                Loading payload...
              </div>
            ) : isDetailImage ? (
              /* Image Viewer */
              <div class="flex flex-col items-center justify-center p-4 bg-slate-50 dark:bg-slate-900 rounded-xl">
                <img
                  src={detailPayloadUrl}
                  alt="Payload Content"
                  class="max-h-[500px] max-w-full rounded-lg shadow-sm object-contain"
                />
              </div>
            ) : isDetailVideo ? (
              /* Video Player */
              <div class="p-4 bg-slate-50 dark:bg-slate-900 rounded-xl flex flex-col items-center">
                <video
                  key={detailData.bundle.id}
                  controls
                  playsinline
                  preload="metadata"
                  class="max-h-[500px] max-w-full rounded-lg shadow-sm bg-black"
                >
                  <source
                    src={detailPayloadUrl}
                    type={detailData.bundle.mime_type}
                  />
                  Your browser does not support the video element.
                </video>
              </div>
            ) : isDetailAudio ? (
              /* Audio Player */
              <div class="p-6 bg-slate-50 dark:bg-slate-900 rounded-xl flex flex-col items-center">
                <span class="mb-3"><Icon name="music" size={28} className="text-slate-400" /></span>
                <audio
                  key={`${detailData.bundle.id}:${detailAudioMimeType ?? ''}`}
                  controls
                  preload="metadata"
                  class="w-full max-w-md"
                >
                  {detailAudioMimeType && (
                    <source
                      src={detailPayloadUrl}
                      type={detailAudioMimeType}
                    />
                  )}
                  <source src={detailPayloadUrl} />
                  Your browser does not support the audio element.
                </audio>
              </div>
            ) : detailData.payload_preview ? (
              /* Markdown / Text Document Viewer */
              <div
                class="prose prose-sm dark:prose-invert max-w-none p-4 bg-slate-50/70 dark:bg-slate-900/50 rounded-xl"
                dangerouslySetInnerHTML={{
                  __html: renderMarkdown(detailData.payload_preview, { allowImages: true }),
                }}
              />
            ) : detailData.hex_dump ? (
              /* Bounded Binary Hex Dump Viewer */
              <div class="space-y-3">
                <div class="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-500 dark:text-slate-400">
                  <span class="font-mono">
                    Binary payload ({detailData.bundle.mime_type} · {formatBytes(detailData.bundle.size)})
                    {detailData.hex_dump_truncated ? ' · showing first 4 KB' : ''}
                  </span>
                  <button
                    type="button"
                    onClick={() => copyHexDump(detailData.hex_dump || '')}
                    class="inline-flex items-center space-x-1 text-slate-500 hover:text-emerald-600 dark:text-slate-400 dark:hover:text-emerald-400 transition"
                    title="Copy hex dump"
                  >
                    <Icon name={copiedHex ? 'check' : 'copy'} size={13} />
                    <span>{copiedHex ? 'Copied' : 'Copy Hex'}</span>
                  </button>
                </div>
                <div class="bg-slate-950 rounded-xl p-4 border border-slate-800 overflow-hidden">
                  <div class="text-[11px] text-slate-400 font-mono mb-2">
                    Offset (h) -- 00 01 02 03 04 05 06 07  08 09 0A 0B 0C 0D 0E 0F -- ASCII
                  </div>
                  <pre
                    data-testid="binary-hex-dump"
                    class="font-mono text-xs text-emerald-400 bg-slate-950 overflow-x-auto max-h-96 select-text"
                  >
                    {detailData.hex_dump}
                  </pre>
                </div>
                {detailData.hex_dump_truncated && (
                  <p class="text-xs text-slate-500 dark:text-slate-400">
                    Hex dump truncated to the first 4 KB. Use the Download button above to inspect the complete file.
                  </p>
                )}
              </div>
            ) : (
              /* Fallback for missing or empty binary files */
              <div class="py-12 text-center text-slate-400">
                <span class="flex justify-center mb-2"><Icon name="package" size={36} className="text-slate-300 dark:text-slate-600" /></span>
                <p class="font-medium text-slate-600 dark:text-slate-300">
                  Binary payload ({formatBytes(detailData.bundle.size)})
                </p>
                <p class="text-xs text-slate-400 mt-1">
                  Click the Download button above to inspect or save this file.
                </p>
              </div>
            )}
          </div>
        </div>
      ) : (
        /* =========================================================================
            LEVEL 1: BUNDLE LIST VIEW
            ========================================================================= */
        <div class="space-y-6">
          {/* Header */}
          <div class="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
            <div>
              <h1 class="text-2xl font-bold tracking-tight text-slate-900 dark:text-white flex items-center space-x-2">
                <Icon name="folder" size={20} className="text-slate-500 dark:text-slate-400" />
                <span>File Bundles</span>
              </h1>
              <p class="text-sm text-slate-500 dark:text-slate-400">
                Inbox for files and documents delivered to endpoint{' '}
                <code class="px-1.5 py-0.5 rounded bg-slate-200 dark:bg-slate-700 font-mono text-xs text-emerald-700 dark:text-emerald-300">
                  {filesEndpoint}
                </code>
              </p>
            </div>

            <button
              onClick={fetchBundles}
              disabled={loading}
              class="inline-flex items-center space-x-1.5 px-3.5 py-2 text-sm font-medium rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 hover:bg-slate-50 dark:hover:bg-slate-700/60 transition shadow-sm"
            >
              <Icon name={loading ? 'loader-2' : 'refresh-cw'} size={14} className={loading ? 'animate-spin' : ''} />
              <span>Refresh</span>
            </button>
          </div>

          {/* Search Bar */}
          <div class="relative">
            <span class="absolute inset-y-0 left-0 pl-3.5 flex items-center text-slate-400 text-sm">
              <Icon name="search" size={14} className="text-slate-400" />
            </span>
            <input
              type="text"
              placeholder="Search by source EID, MIME type or bundle ID..."
              aria-label="Search by source EID, MIME type or bundle ID"
              value={searchFilter}
              onInput={(e) => setSearchFilter((e.target as HTMLInputElement).value)}
              class="w-full pl-10 pr-4 py-2 text-sm bg-white dark:bg-slate-800 text-slate-900 dark:text-white rounded-xl border border-slate-200 dark:border-slate-700 focus:border-emerald-500 outline-none shadow-sm transition"
            />
          </div>

          {/* Error Banner */}
          {error && (
            <div role="alert" class="p-3.5 rounded-xl bg-red-50 dark:bg-red-950/40 border border-red-200 dark:border-red-800 text-xs text-red-600 dark:text-red-400">
              {error}
            </div>
          )}

          {/* List of Bundles */}
          {loading && bundles.length === 0 ? (
            <div class="py-16 text-center text-slate-400">
              <span>Loading file bundles...</span>
            </div>
          ) : filtered.length === 0 ? (
            <div class="py-16 text-center text-slate-400 bg-white dark:bg-slate-800 rounded-2xl border border-slate-200 dark:border-slate-700 p-8 shadow-sm">
              <span class="flex justify-center mb-2"><Icon name="inbox" size={36} className="text-slate-300 dark:text-slate-600" /></span>
              <p class="font-medium text-slate-600 dark:text-slate-300">No file bundles received yet</p>
              <p class="text-xs text-slate-400 mt-1 max-w-sm mx-auto">
                Bundles addressed to this station's <code class="font-mono">/files</code> service will automatically appear here.
              </p>
            </div>
          ) : (
            <div class="bg-white dark:bg-slate-800 rounded-2xl shadow-sm border border-slate-200 dark:border-slate-700 divide-y divide-slate-200 dark:divide-slate-700 overflow-hidden">
              {filtered.map((b) => {
                const mime = (b.mime_type || '').trim().toLowerCase();
                return (
                <div
                  key={b.id}
                  role="button"
                  tabIndex={0}
                  onClick={() => {
                    if (onSelectBundle) onSelectBundle(b.id);
                  }}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault();
                      if (onSelectBundle) onSelectBundle(b.id);
                    }
                  }}
                  class="cursor-pointer hover:bg-slate-50 dark:hover:bg-slate-700/40 p-4 sm:p-5 transition flex flex-col sm:flex-row sm:items-center justify-between gap-3 group focus:outline-none focus:ring-2 focus:ring-inset focus:ring-emerald-500"
                >
                  <div class="flex items-start space-x-3 min-w-0">
                    {/* Icon */}
                    <div class="w-10 h-10 rounded-xl bg-slate-100 dark:bg-slate-700 text-slate-600 dark:text-slate-300 flex-shrink-0 flex items-center justify-center" aria-hidden="true">
                      <Icon
                        name={
                          mime.startsWith('image/')
                            ? 'file-image'
                            : mime.startsWith('video/')
                            ? 'file-video'
                            : mime.startsWith('audio/')
                            ? 'file-audio'
                            : mime.includes('pdf')
                            ? 'file-text'
                            : mime.includes('zip') ||
                              mime.includes('compressed') ||
                              mime.includes('tar') ||
                              mime.includes('gzip') ||
                              mime.includes('zstd') ||
                              mime.includes('xz') ||
                              mime.includes('bzip')
                            ? 'file-archive'
                            : mime.includes('sqlite') || mime.includes('sql')
                            ? 'database'
                            : mime.includes('gpx') ||
                              mime.includes('kml') ||
                              mime.includes('geo')
                            ? 'map'
                            : mime.startsWith('text/')
                            ? 'file-text'
                            : 'package'
                        }
                        size={18}
                      />
                    </div>

                    <div class="min-w-0">
                      <div class="flex items-center space-x-2 mb-1 flex-wrap">
                        <span class="font-bold text-sm text-slate-900 dark:text-white font-mono truncate">
                          {b.source_eid}
                        </span>

                        <SecurityBadge status={b.auth_status} showLabel={false} />

                        {!b.is_read && (
                          <span class="px-2 py-0.5 text-[10px] font-bold rounded-full bg-emerald-100 text-emerald-800 dark:bg-emerald-900/60 dark:text-emerald-300">
                            NEW
                          </span>
                        )}

                        {b.is_sticky && (
                          <span class="px-2 py-0.5 text-[10px] font-bold rounded-full bg-amber-100 text-amber-800 dark:bg-amber-900/60 dark:text-amber-300">
                            <span class="inline-flex items-center gap-1"><Icon name="pin" size={11} /> STICKY</span>
                          </span>
                        )}

                        {b.expiry_timestamp > 0 && b.expiry_timestamp <= Date.now() && (
                          <span
                            class="px-2 py-0.5 text-[10px] font-bold rounded-full bg-slate-200 text-slate-700 dark:bg-slate-700 dark:text-slate-300 flex items-center space-x-1 cursor-help"
                            title={`Lifetime expired on ${formatDate(
                              b.expiry_timestamp
                            )} — retained under station storage quota`}
                          >
                            <span class="inline-flex items-center gap-1"><Icon name="clock" size={11} /> EXPIRED</span>
                          </span>
                        )}
                      </div>

                      <div class="flex items-center space-x-3 text-xs text-slate-500 dark:text-slate-400">
                        <span>{formatDate(b.created_at)}</span>
                        <span>·</span>
                        <span>{formatBytes(b.size)}</span>
                        <span>·</span>
                        <span class="font-mono text-[11px] text-slate-500 dark:text-slate-400">
                          {b.mime_type}
                        </span>
                      </div>
                    </div>
                  </div>

                  {/* Actions on Card */}
                  <div class="flex items-center space-x-2 self-end sm:self-center">
                    {/* Toggle Sticky Button */}
                    <button
                      onClick={(e) => handleToggleSticky(b.id, e)}
                      class={`p-2 rounded-lg border transition ${
                        b.is_sticky
                          ? 'border-amber-300 dark:border-amber-700 text-amber-600 dark:text-amber-300 bg-amber-50 dark:bg-amber-950/40'
                          : 'border-transparent hover:bg-slate-100 dark:hover:bg-slate-700 text-slate-400'
                      }`}
                      title={b.is_sticky ? 'Sticky (protected)' : 'Mark sticky'}
                      aria-label={b.is_sticky ? 'Unpin file' : 'Pin file'}
                    >
                      <Icon name="pin" size={14} />
                    </button>

                    {/* Download */}
                    <a
                      href={`/api/files/v1/${encodeURIComponent(b.id)}/payload?download=true`}
                      download
                      onClick={(e) => e.stopPropagation()}
                      class="p-2 text-slate-400 hover:text-slate-700 dark:hover:text-white hover:bg-slate-100 dark:hover:bg-slate-700 rounded-lg transition"
                      title="Download payload"
                      aria-label="Download payload"
                    >
                      <Icon name="download" size={14} />
                    </a>

                    {/* Delete */}
                    <button
                      onClick={(e) => handleDelete(b.id, e)}
                      class="p-2 text-slate-400 hover:text-red-600 dark:hover:text-red-400 hover:bg-red-50 dark:hover:bg-red-950/40 rounded-lg transition"
                      title="Delete bundle"
                      aria-label="Delete bundle"
                    >
                      <Icon name="trash-2" size={14} />
                    </button>
                  </div>
                </div>
                );
              })}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
