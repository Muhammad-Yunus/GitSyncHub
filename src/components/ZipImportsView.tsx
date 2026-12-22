import {
  CheckCircle2,
  FileArchive,
  FolderSearch,
  GitCommitHorizontal,
  GitPullRequestDraft,
  RefreshCw,
  Send,
  Sparkles,
  Trash2,
  Upload,
  XCircle,
} from 'lucide-react';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { api, formatRelativeTime } from '../api';
import type {
  RepositoryRow,
  ZipDiffPreview,
  ZipImportRow,
  ZipPatternRow,
} from '../types';

interface ZipImportsViewProps {
  repositories: RepositoryRow[];
  onRefreshAll: () => Promise<void>;
  onOpenSettings?: () => void;
  onNotify: (msg: string, tone: 'success' | 'error' | 'info') => void;
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export function ZipImportsView({ repositories, onRefreshAll, onOpenSettings, onNotify }: ZipImportsViewProps) {
  const [watchedDir, setWatchedDir] = useState('');
  const [dirExists, setDirExists] = useState(true);
  const [excludePatterns, setExcludePatterns] = useState<string[]>([]);
  const [imports, setImports] = useState<ZipImportRow[]>([]);
  const [patterns, setPatterns] = useState<ZipPatternRow[]>([]);
  const [statusFilter, setStatusFilter] = useState<'pending' | 'all' | 'merged' | 'dismissed'>('pending');
  const [loading, setLoading] = useState(false);
  const [scanning, setScanning] = useState(false);
  const [syncDetectedBusy, setSyncDetectedBusy] = useState(false);
  const [rematching, setRematching] = useState(false);
  const [uploading, setUploading] = useState(false);

  const [selectedId, setSelectedId] = useState<number | null>(null);
  const [targetRepoKey, setTargetRepoKey] = useState('');
  const [rememberPattern, setRememberPattern] = useState(true);
  const [inspecting, setInspecting] = useState(false);
  const [diff, setDiff] = useState<ZipDiffPreview | null>(null);

  const [commitMessage, setCommitMessage] = useState('');
  const [commitBody, setCommitBody] = useState('');
  const [pushTargets, setPushTargets] = useState<'both' | 'github' | 'gitlab'>('both');
  const [includeDeletes, setIncludeDeletes] = useState(false);
  const [purgeExcludedFromGit, setPurgeExcludedFromGit] = useState(false);
  const [deleteZipAfterSuccess, setDeleteZipAfterSuccess] = useState(true);
  const [pushing, setPushing] = useState(false);

  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const loadZipData = useCallback(async () => {
    setLoading(true);
    try {
      const data = await api.getZipImports();
      setWatchedDir(data.watchedDir);
      setDirExists(data.dirExists);
      setExcludePatterns(Array.isArray(data.excludePatterns) ? data.excludePatterns : []);
      if (typeof data.deleteZipAfterSync === 'boolean') {
        setDeleteZipAfterSuccess(data.deleteZipAfterSync);
      }
      setImports(data.imports);
      setPatterns(data.patterns);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Gagal memuat daftar ZIP', 'error');
    } finally {
      setLoading(false);
    }
  }, [onNotify]);

  useEffect(() => {
    loadZipData();
  }, [loadZipData]);

  const filteredImports = useMemo(() => {
    if (statusFilter === 'all') return imports;
    if (statusFilter === 'pending') {
      return imports.filter((i) => i.status === 'detected' || i.status === 'inspected');
    }
    return imports.filter((i) => i.status === statusFilter);
  }, [imports, statusFilter]);

  const selectedZip = useMemo(
    () => imports.find((i) => i.id === selectedId) || null,
    [imports, selectedId]
  );

  // Sync default selection when a new item is clicked or list loads
  useEffect(() => {
    if (selectedId && !imports.some((i) => i.id === selectedId)) {
      setSelectedId(null);
      setDiff(null);
    }
  }, [imports, selectedId]);

  const selectZipItem = (item: ZipImportRow) => {
    setSelectedId(item.id);
    setDiff(null);
    const defaultRepo =
      item.confirmedRepoPairKey ||
      (item.suggestedMatches.length > 0 && item.suggestedMatches[0].score >= 60
        ? item.suggestedMatches[0].pairKey
        : '');
    setTargetRepoKey(defaultRepo);
    setRememberPattern(true);
    setIncludeDeletes(false);
    setPurgeExcludedFromGit(false);
  };

  const handleScanDownloads = async () => {
    setScanning(true);
    try {
      const res = await api.scanZipDownloads();
      setWatchedDir(res.scannedDir);
      setDirExists(res.dirExists);
      setImports(res.imports);
      setPatterns(res.patterns);
      await onRefreshAll();
      if (!res.dirExists) {
        onNotify(`Folder tidak ditemukan: ${res.scannedDir}`, 'info');
      } else if (res.newlyDetected.length > 0) {
        onNotify(`${res.newlyDetected.length} file ZIP baru terdeteksi di Downloads/.`, 'success');
      } else {
        onNotify('Tidak ada file ZIP baru di folder Downloads/.', 'info');
      }
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Scan folder gagal', 'error');
    } finally {
      setScanning(false);
    }
  };

  const handleSyncByDetectedZip = async () => {
    setSyncDetectedBusy(true);
    try {
      const res = await api.syncDetectedZips();
      setImports(res.imports);
      setPatterns(res.patterns);
      await onRefreshAll();
      const s = res.summary;
      onNotify(
        `Sync by ZIP selesai: ${s.newlyDetectedCount} baru, ${s.rematchedCount} di-match ulang, ${s.inspectedCount} diff disiapkan (push tetap manual).`,
        s.errors.length > 0 ? 'error' : 'success'
      );
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Sync by detected ZIP gagal', 'error');
    } finally {
      setSyncDetectedBusy(false);
    }
  };

  const handleRematch = async (id: number) => {
    setRematching(true);
    try {
      const res = await api.rematchZip(id);
      setImports(res.imports);
      if (res.zipImport.confirmedRepoPairKey) {
        setTargetRepoKey(res.zipImport.confirmedRepoPairKey);
      }
      onNotify('Pencocokan fuzzy diperbarui berdasarkan katalog repo terbaru.', 'info');
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Re-match gagal', 'error');
    } finally {
      setRematching(false);
    }
  };

  const handleUploadFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    if (!file.name.toLowerCase().endsWith('.zip')) {
      onNotify('Hanya file .zip yang didukung.', 'error');
      e.target.value = '';
      return;
    }
    setUploading(true);
    try {
      const base64 = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result || ''));
        reader.onerror = () => reject(new Error('Gagal membaca file ZIP.'));
        reader.readAsDataURL(file);
      });
      const res = await api.uploadZipFile({ fileName: file.name, contentBase64: base64 });
      setImports(res.imports);
      selectZipItem(res.zipImport);
      await onRefreshAll();
      onNotify(`ZIP "${file.name}" berhasil dimuat untuk pemeriksaan.`, 'success');
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Upload ZIP gagal', 'error');
    } finally {
      setUploading(false);
      e.target.value = '';
    }
  };

  const handleInspectDiff = async (zipItem: ZipImportRow, repoKey: string) => {
    if (!repoKey) {
      onNotify('Pilih target repository terlebih dahulu.', 'info');
      return;
    }
    setInspecting(true);
    setDiff(null);
    try {
      if (rememberPattern) {
        const confirmed = await api.confirmZipMatch(zipItem.id, {
          repoPairKey: repoKey,
          rememberPattern: true,
        });
        setPatterns(confirmed.patterns);
      }
      const res = await api.inspectZipDiff(zipItem.id, repoKey);
      setImports(res.imports);
      setDiff(res.diff);
      setCommitMessage(res.diff.autoCommitMessage);
      setCommitBody(res.diff.autoCommitBody || '');
      if (res.diff.hasGithub && res.diff.hasGitlab) {
        setPushTargets('both');
      } else if (res.diff.hasGithub) {
        setPushTargets('github');
      } else {
        setPushTargets('gitlab');
      }
      onNotify('Analisis diff selesai. Periksa pesan commit lalu klik Commit & Push.', 'success');
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Gagal memeriksa isi ZIP', 'error');
    } finally {
      setInspecting(false);
    }
  };

  const handleCommitAndPush = async () => {
    if (!selectedZip || !diff) return;
    if (commitMessage.trim().length < 3) {
      onNotify('Pesan commit minimal 3 karakter.', 'error');
      return;
    }
    setPushing(true);
    try {
      const res = await api.commitAndPushZip(selectedZip.id, {
        repoPairKey: diff.repoPairKey,
        commitMessage: commitMessage.trim(),
        commitBody: commitBody.trim() || undefined,
        expectedBaseSha: diff.baseSha || undefined,
        targets: pushTargets,
        includeDeletes,
        purgeExcludedFromGit,
        deleteZipAfterSuccess,
        rememberPattern,
      });
      setImports(res.imports);
      setPatterns(res.patterns);
      setDiff(null);
      await onRefreshAll();
      const extraNotes: string[] = [];
      if (res.result.purgedExcludedCount && res.result.purgedExcludedCount > 0) {
        extraNotes.push(`${res.result.purgedExcludedCount} file excluded dihapus dari Git`);
      }
      if (res.result.gitignoreUpdated) {
        extraNotes.push('.gitignore diperbarui');
      }
      if (res.result.deletedSourceZip) {
        extraNotes.push('file ZIP dihapus dari Downloads/');
      }
      onNotify(
        `Berhasil push ${res.result.commitSha} ke ${res.result.pushedTo.join(' & ')}${extraNotes.length ? ` · ${extraNotes.join(', ')}` : ''}.`,
        'success'
      );
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Commit & Push gagal', 'error');
    } finally {
      setPushing(false);
    }
  };

  const handleDismiss = async (id: number) => {
    try {
      await api.dismissZipImport(id);
      await loadZipData();
      await onRefreshAll();
      if (selectedId === id) {
        setSelectedId(null);
        setDiff(null);
      }
      onNotify('File ZIP diabaikan.', 'info');
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Gagal mengabaikan ZIP', 'error');
    }
  };

  const handleDeleteRecord = async (id: number) => {
    try {
      await api.deleteZipImport(id);
      await loadZipData();
      await onRefreshAll();
      if (selectedId === id) {
        setSelectedId(null);
        setDiff(null);
      }
      onNotify('Riwayat import ZIP dihapus (file asli di Downloads/ tetap aman).', 'info');
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Gagal menghapus riwayat', 'error');
    }
  };

  const handleDeletePattern = async (id: number) => {
    try {
      const res = await api.deleteZipPattern(id);
      setPatterns(res.patterns);
      onNotify('Pola nama file yang diingat telah dihapus.', 'info');
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Gagal menghapus pola', 'error');
    }
  };

  return (
    <div className="flex flex-col gap-5">
      {/* Header */}
      <div className="flex flex-col lg:flex-row lg:items-end justify-between gap-4">
        <div>
          <h1 className="font-display text-2xl font-bold tracking-tight text-slate-900">
            AI Studio ZIP Import &amp; Safe Merge
          </h1>
          <p className="text-sm text-slate-600 mt-1">
            Deteksi otomatis file export <code className="font-mono text-xs bg-white/70 px-1.5 py-0.5 rounded">.zip</code> di folder Downloads untuk menghindari pembatasan integrasi langsung GitHub. Commit &amp; push hanya dijalankan setelah Anda klik.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          <input
            ref={fileInputRef}
            type="file"
            accept=".zip,application/zip"
            className="hidden"
            onChange={handleUploadFile}
          />
          <button
            type="button"
            onClick={() => fileInputRef.current?.click()}
            disabled={uploading}
            className="inline-flex items-center gap-2 px-4 py-2 rounded-full glass-pill-control text-xs font-semibold text-slate-800 hover:bg-white/95 transition-colors cursor-pointer disabled:opacity-50"
          >
            <Upload className="w-3.5 h-3.5" />
            {uploading ? 'Mengunggah...' : 'Upload ZIP Manual'}
          </button>

          <button
            type="button"
            onClick={handleSyncByDetectedZip}
            disabled={syncDetectedBusy || loading}
            className="inline-flex items-center gap-2 px-4 py-2 rounded-full glass-pill-control text-xs font-semibold text-indigo-800 hover:bg-white/95 transition-colors cursor-pointer disabled:opacity-50"
          >
            <Sparkles className={`w-3.5 h-3.5 ${syncDetectedBusy ? 'animate-pulse' : ''}`} />
            {syncDetectedBusy ? 'Memproses ZIP...' : 'Sync by Detected ZIP'}
          </button>

          <button
            type="button"
            onClick={handleScanDownloads}
            disabled={scanning || loading}
            className="inline-flex items-center gap-2 px-4 py-2 rounded-full bg-slate-900 text-white text-xs font-semibold hover:bg-slate-800 transition-colors cursor-pointer disabled:opacity-50"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${scanning ? 'animate-spin' : ''}`} />
            {scanning ? 'Memindai...' : 'Scan Downloads/'}
          </button>
        </div>
      </div>

      {/* Watched folder status strip */}
      <div className="glass-card rounded-[20px] px-4 py-3 flex flex-col gap-2 text-xs">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
          <div className="flex items-center gap-2.5 min-w-0">
            <FolderSearch className="w-4 h-4 text-indigo-600 shrink-0" />
            <span className="font-semibold text-slate-700 shrink-0">Folder dipantau:</span>
            <span className="font-mono text-slate-900 truncate">{watchedDir || '~/Downloads'}</span>
          </div>
          <span className={`font-semibold whitespace-nowrap ${dirExists ? 'text-emerald-700' : 'text-amber-700'}`}>
            {dirExists ? 'Aktif memantau setiap 5 detik' : 'Folder tidak ditemukan di mesin server'}
          </span>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-slate-200/60">
          <div className="flex flex-wrap items-center gap-1.5 min-w-0 text-[11px]">
            <span className="font-semibold text-slate-600">Dikecualikan:</span>
            {excludePatterns.length === 0 ? (
              <span className="text-slate-500">Tidak ada (semua file di-sync)</span>
            ) : (
              excludePatterns.map((p) => (
                <code
                  key={p}
                  className="font-mono px-2 py-0.5 rounded-md bg-white/80 border border-slate-200/70 text-slate-800"
                >
                  {p}
                </code>
              ))
            )}
          </div>
          {onOpenSettings && (
            <button
              type="button"
              onClick={onOpenSettings}
              className="text-[11px] font-semibold text-indigo-700 hover:text-indigo-900 whitespace-nowrap cursor-pointer"
            >
              Atur Pengecualian →
            </button>
          )}
        </div>
      </div>

      {/* Main 2-column layout */}
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-5 items-start">
        {/* Left column: Detected ZIP list */}
        <div className="xl:col-span-5 glass-card rounded-[24px] p-4 flex flex-col gap-3">
          <div className="flex items-center justify-between gap-2">
            <h2 className="font-display text-sm font-bold text-slate-900">File ZIP Terdeteksi</h2>
            <div className="flex items-center gap-1 p-0.5 rounded-lg bg-white/60 text-[11px]">
              {(['pending', 'all', 'merged', 'dismissed'] as const).map((tab) => (
                <button
                  key={tab}
                  type="button"
                  onClick={() => setStatusFilter(tab)}
                  className={`px-2 py-1 rounded-md font-medium capitalize cursor-pointer ${
                    statusFilter === tab ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  {tab === 'pending' ? 'Baru' : tab}
                </button>
              ))}
            </div>
          </div>

          {filteredImports.length === 0 ? (
            <div className="py-10 px-4 text-center flex flex-col items-center gap-2">
              <FileArchive className="w-8 h-8 text-slate-400" />
              <p className="text-xs font-semibold text-slate-800">
                {statusFilter === 'pending'
                  ? 'Belum ada file ZIP baru di Downloads/'
                  : 'Tidak ada data pada filter ini'}
              </p>
              <p className="text-[11.5px] text-slate-500 max-w-xs">
                Download ZIP versi terbaru dari Google AI Studio ke folder Downloads, atau gunakan tombol Upload ZIP Manual.
              </p>
            </div>
          ) : (
            <ul className="space-y-2 max-h-[520px] overflow-y-auto pr-1">
              {filteredImports.map((item) => {
                const isSelected = selectedId === item.id;
                const topMatch = item.suggestedMatches[0];
                return (
                  <li key={item.id}>
                    <button
                      type="button"
                      onClick={() => selectZipItem(item)}
                      className={`w-full text-left rounded-2xl p-3 border transition-all cursor-pointer ${
                        isSelected
                          ? 'bg-white/95 border-indigo-300 shadow-sm'
                          : 'bg-white/60 border-white/80 hover:bg-white/85'
                      }`}
                    >
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0">
                          <div className="font-mono text-xs font-semibold text-slate-900 truncate">
                            {item.fileName}
                          </div>
                          <div className="text-[11px] text-slate-500 mt-0.5 flex flex-wrap items-center gap-x-2">
                            <span>{formatBytes(item.fileSize)}</span>
                            <span aria-hidden="true">·</span>
                            <span>{formatRelativeTime(item.detectedAt)}</span>
                            <span aria-hidden="true">·</span>
                            <span className="capitalize">{item.source}</span>
                          </div>
                        </div>
                        <span
                          className={`text-[10.5px] font-semibold px-2 py-0.5 rounded-full shrink-0 ${
                            item.status === 'merged'
                              ? 'bg-emerald-100 text-emerald-800'
                              : item.status === 'inspected'
                                ? 'bg-indigo-100 text-indigo-800'
                                : item.status === 'dismissed'
                                  ? 'bg-slate-200 text-slate-600'
                                  : 'bg-amber-100 text-amber-800'
                          }`}
                        >
                          {item.status === 'detected'
                            ? 'Perlu Cek'
                            : item.status === 'inspected'
                              ? 'Siap Push'
                              : item.status === 'merged'
                                ? 'Merged'
                                : 'Diabaikan'}
                        </span>
                      </div>

                      {item.metadataHint && (
                        <div className="text-[11px] text-slate-600 mt-1.5">
                          Hint internal: <span className="font-mono font-medium">{item.metadataHint}</span>
                        </div>
                      )}

                      <div className="text-[11px] mt-1.5">
                        {item.confirmedRepoPairKey ? (
                          <span className="text-emerald-700 font-medium">
                            Target: {item.confirmedRepoPairKey}
                          </span>
                        ) : topMatch ? (
                          <span className="text-indigo-700 font-medium">
                            Saran teratas: {topMatch.name} ({topMatch.score}%)
                          </span>
                        ) : (
                          <span className="text-amber-700">
                            Tidak ada kecocokan otomatis — pilih repo manual
                          </span>
                        )}
                      </div>
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
        </div>

        {/* Right column: Repo matching, diff inspection & explicit push */}
        <div className="xl:col-span-7 flex flex-col gap-5">
          {!selectedZip ? (
            <div className="glass-card rounded-[24px] p-10 text-center flex flex-col items-center gap-2">
              <Sparkles className="w-8 h-8 text-indigo-500" />
              <h2 className="font-display text-base font-bold text-slate-900">
                Pilih file ZIP untuk memeriksa kecocokan repo
              </h2>
              <p className="text-xs text-slate-600 max-w-md">
                Engine pencocokan menganalisis pola nama file yang diingat, token nama, Levenshtein ratio, serta membaca <code className="font-mono">metadata.json</code>/<code className="font-mono">package.json</code> di dalam ZIP secara read-only.
              </p>
            </div>
          ) : (
            <div className="glass-card rounded-[24px] p-5 flex flex-col gap-4">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div className="min-w-0">
                  <div className="text-[11px] font-semibold text-indigo-700 uppercase tracking-wide">
                    Apakah ini file version Google AI Studio?
                  </div>
                  <h2 className="font-mono text-sm font-bold text-slate-900 mt-0.5 break-all">
                    {selectedZip.fileName}
                  </h2>
                  <div className="text-[11.5px] text-slate-600 mt-1">
                    Pola stem: <code className="font-mono bg-white/80 px-1.5 py-0.5 rounded">{selectedZip.stemPattern}</code>
                    {selectedZip.metadataHint && (
                      <>
                        {' · '}Hint metadata: <code className="font-mono bg-white/80 px-1.5 py-0.5 rounded">{selectedZip.metadataHint}</code>
                      </>
                    )}
                  </div>
                </div>

                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    disabled={rematching}
                    onClick={() => handleRematch(selectedZip.id)}
                    className="px-3 py-1.5 rounded-lg bg-white/75 text-xs font-medium text-indigo-700 hover:bg-white cursor-pointer disabled:opacity-50"
                  >
                    {rematching ? 'Mencocokkan...' : 'Re-match'}
                  </button>
                  {selectedZip.status !== 'dismissed' && (
                    <button
                      type="button"
                      onClick={() => handleDismiss(selectedZip.id)}
                      className="px-3 py-1.5 rounded-lg bg-white/75 text-xs font-medium text-slate-600 hover:text-slate-900 cursor-pointer"
                    >
                      Abaikan
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => handleDeleteRecord(selectedZip.id)}
                    title="Hapus dari daftar"
                    className="p-1.5 rounded-lg text-slate-400 hover:text-rose-600 hover:bg-rose-50/70 cursor-pointer"
                  >
                    <Trash2 className="w-4 h-4" />
                  </button>
                </div>
              </div>

              {/* Ranked Fuzzy Suggestions */}
              <div className="flex flex-col gap-2">
                <div className="text-xs font-semibold text-slate-800">
                  Saran Target Repository ({selectedZip.suggestedMatches.length})
                </div>

                {selectedZip.suggestedMatches.length === 0 ? (
                  <div className="rounded-xl bg-amber-50/90 border border-amber-200/80 px-3.5 py-3 text-xs text-amber-900">
                    Tidak ada repository yang cukup mirip ditemukan secara otomatis. Silakan pilih target repository secara manual di bawah ini.
                  </div>
                ) : (
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-2">
                    {selectedZip.suggestedMatches.map((m) => {
                      const active = targetRepoKey === m.pairKey;
                      return (
                        <button
                          key={m.pairKey}
                          type="button"
                          onClick={() => setTargetRepoKey(m.pairKey)}
                          className={`text-left rounded-xl p-3 border transition-all cursor-pointer ${
                            active
                              ? 'bg-indigo-50/95 border-indigo-400 ring-1 ring-indigo-300'
                              : 'bg-white/70 border-white/90 hover:bg-white'
                          }`}
                        >
                          <div className="flex items-center justify-between gap-2">
                            <span className="font-semibold text-xs text-slate-900 truncate">{m.name}</span>
                            <span
                              className={`text-[11px] font-mono font-bold px-2 py-0.5 rounded-full shrink-0 ${
                                m.matchedByPattern
                                  ? 'bg-emerald-100 text-emerald-800'
                                  : m.score >= 70
                                    ? 'bg-indigo-100 text-indigo-800'
                                    : 'bg-slate-200 text-slate-700'
                              }`}
                            >
                              {m.score}%
                            </span>
                          </div>
                          <div className="text-[11px] text-slate-500 mt-1 truncate">{m.reason}</div>
                        </button>
                      );
                    })}
                  </div>
                )}

                {/* Manual Repo Selector Fallback */}
                <div className="pt-2 flex flex-col sm:flex-row sm:items-center gap-2.5">
                  <select
                    value={targetRepoKey}
                    onChange={(e) => setTargetRepoKey(e.target.value)}
                    aria-label="Pilih target repository manual"
                    className="flex-1 rounded-xl bg-white/85 border border-slate-200/80 px-3 py-2 text-xs text-slate-900 focus:outline-none focus:ring-2 focus:ring-indigo-400"
                  >
                    <option value="">— Pilih repository secara manual —</option>
                    {repositories.map((r) => (
                      <option key={r.id} value={r.pairKey}>
                        {r.name} ({r.githubRepoFullName ? 'GH' : ''}{r.githubRepoFullName && r.gitlabProjectId ? '+' : ''}{r.gitlabProjectId ? 'GL' : ''})
                      </option>
                    ))}
                  </select>

                  <button
                    type="button"
                    disabled={!targetRepoKey || inspecting}
                    onClick={() => handleInspectDiff(selectedZip, targetRepoKey)}
                    className="inline-flex items-center justify-center gap-1.5 px-4 py-2 rounded-xl bg-slate-900 text-white text-xs font-semibold hover:bg-slate-800 disabled:opacity-45 cursor-pointer whitespace-nowrap"
                  >
                    <GitPullRequestDraft className={`w-3.5 h-3.5 ${inspecting ? 'animate-spin' : ''}`} />
                    {inspecting ? 'Memeriksa Diff...' : 'Periksa Perubahan'}
                  </button>
                </div>

                <label className="flex items-center gap-2 text-xs text-slate-700 pt-1 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={rememberPattern}
                    onChange={(e) => setRememberPattern(e.target.checked)}
                    className="rounded border-slate-300 text-indigo-600 focus:ring-indigo-500"
                  />
                  Ingat format nama file <code className="font-mono text-[11px] bg-white/75 px-1 rounded">{selectedZip.stemPattern}</code> untuk export berikutnya
                </label>
              </div>

              {/* Previously Merged Summary */}
              {selectedZip.status === 'merged' && selectedZip.lastCommitSha && !diff && (
                <div className="rounded-xl bg-emerald-50/90 border border-emerald-200/80 p-3 text-xs text-emerald-900 flex items-start gap-2">
                  <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5" />
                  <div>
                    <div className="font-semibold">
                      Sudah di-merge ({selectedZip.lastCommitSha}) ke {selectedZip.confirmedRepoPairKey}
                    </div>
                    {selectedZip.lastCommitMessage && (
                      <div className="font-mono text-[11px] mt-0.5">{selectedZip.lastCommitMessage}</div>
                    )}
                  </div>
                </div>
              )}

              {/* Diff Preview & Explicit Push Panel */}
              {diff && (
                <div className="border-t border-slate-200/70 pt-4 flex flex-col gap-3">
                  <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                    <div className="font-semibold text-slate-900 flex items-center gap-1.5">
                      <GitCommitHorizontal className="w-4 h-4 text-indigo-600" />
                      Perbandingan dengan {diff.repoName} ({diff.branch}
                      {diff.baseSha ? ` · ${diff.baseSha.slice(0, 7)}` : ''})
                    </div>
                    <div className="flex flex-wrap items-center gap-2 font-mono text-[11px]">
                      <span className="text-emerald-700 font-semibold">+{diff.addedCount} baru</span>
                      <span className="text-amber-700 font-semibold">~{diff.modifiedCount} ubah</span>
                      <span className="text-rose-700 font-semibold">-{diff.deletedCount} hapus</span>
                      <span className="text-slate-500">({diff.unchangedCount} sama)</span>
                      {typeof diff.excludedCount === 'number' && diff.excludedCount > 0 && (
                        <span className="text-indigo-700 font-semibold">
                          · {diff.excludedCount} dilewati (exclude)
                        </span>
                      )}
                    </div>
                  </div>

                  {diff.divergedWarning && (
                    <div className="rounded-xl bg-rose-50/95 border border-rose-200 px-3 py-2.5 text-xs text-rose-900 font-medium">
                      Peringatan Konflik Remote: {diff.divergedWarning}
                    </div>
                  )}

                  {diff.truncated && (
                    <div className="text-[11px] text-slate-600">
                      Menampilkan 150 file pertama per kategori (total dihitung akurat di atas).
                    </div>
                  )}

                  {diff.addedCount === 0 && diff.modifiedCount === 0 && (!includeDeletes || diff.deletedCount === 0) ? (
                    <div className="rounded-xl bg-slate-100/80 px-3 py-2.5 text-xs text-slate-700">
                      Tidak ada perubahan isi file terhadap branch {diff.branch}.
                    </div>
                  ) : (
                    <div className="grid grid-cols-1 md:grid-cols-3 gap-2 max-h-48 overflow-y-auto text-[11px] font-mono">
                      <div className="rounded-xl bg-emerald-50/75 p-2.5">
                        <div className="font-sans font-semibold text-emerald-800 mb-1">Ditambahkan ({diff.addedCount})</div>
                        {diff.added.length === 0 ? (
                          <div className="text-emerald-700/60">—</div>
                        ) : (
                          diff.added.map((f) => <div key={f} className="truncate text-emerald-900">+ {f}</div>)
                        )}
                      </div>
                      <div className="rounded-xl bg-amber-50/75 p-2.5">
                        <div className="font-sans font-semibold text-amber-800 mb-1">Dimodifikasi ({diff.modifiedCount})</div>
                        {diff.modified.length === 0 ? (
                          <div className="text-amber-700/60">—</div>
                        ) : (
                          diff.modified.map((f) => <div key={f} className="truncate text-amber-900">~ {f}</div>)
                        )}
                      </div>
                      <div className="rounded-xl bg-rose-50/75 p-2.5">
                        <div className="font-sans font-semibold text-rose-800 mb-1">Tidak Ada di ZIP ({diff.deletedCount})</div>
                        {diff.deleted.length === 0 ? (
                          <div className="text-rose-700/60">—</div>
                        ) : (
                          diff.deleted.map((f) => <div key={f} className="truncate text-rose-900">- {f}</div>)
                        )}
                      </div>
                    </div>
                  )}

                  {diff.deletedCount > 0 && (
                    <label className="flex items-center gap-2 text-xs text-rose-800 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={includeDeletes}
                        onChange={(e) => setIncludeDeletes(e.target.checked)}
                        className="rounded border-rose-300 text-rose-600 focus:ring-rose-500"
                      />
                      Ikut hapus {diff.deletedCount} file yang tidak ada di dalam ZIP (default aman: tidak dihapus)
                    </label>
                  )}

                  {((diff.trackedExcludedCount ?? 0) > 0 || (diff.missingGitignorePatterns?.length ?? 0) > 0) && (
                    <div className="rounded-xl bg-amber-50/95 border border-amber-200/90 p-3 flex flex-col gap-2 text-xs text-amber-950">
                      <label className="flex items-start gap-2.5 cursor-pointer">
                        <input
                          type="checkbox"
                          checked={purgeExcludedFromGit}
                          onChange={(e) => setPurgeExcludedFromGit(e.target.checked)}
                          className="mt-0.5 rounded border-amber-400 text-amber-700 focus:ring-amber-500"
                        />
                        <div>
                          <div className="font-semibold">
                            {(diff.trackedExcludedCount ?? 0) > 0
                              ? `Untrack & hapus ${diff.trackedExcludedCount} file excluded dari Git (lokal & remote)`
                              : 'Tambahkan pola pengecualian ke .gitignore repo'}
                          </div>
                          <div className="text-[11px] text-amber-900/85 mt-0.5">
                            {(diff.trackedExcludedCount ?? 0) > 0 && 'Ditemukan file yang terlanjur ter-track di Git pada folder yang dikecualikan. '}
                            {(diff.missingGitignorePatterns?.length ?? 0) > 0 && (
                              <>
                                Pola belum ada di <code className="font-mono">.gitignore</code>:{' '}
                                <code className="font-mono">{diff.missingGitignorePatterns?.join(', ')}</code>.
                              </>
                            )}
                          </div>
                        </div>
                      </label>
                      {(diff.trackedExcludedFiles?.length ?? 0) > 0 && (
                        <div className="max-h-24 overflow-y-auto rounded-lg bg-white/75 px-2.5 py-1.5 font-mono text-[10.5px] text-amber-950 space-y-0.5">
                          {diff.trackedExcludedFiles?.slice(0, 20).map((f) => (
                            <div key={f} className="truncate">− {f}</div>
                          ))}
                          {(diff.trackedExcludedCount ?? 0) > 20 && (
                            <div className="text-amber-800/80">… dan {(diff.trackedExcludedCount ?? 0) - 20} file lainnya</div>
                          )}
                        </div>
                      )}
                    </div>
                  )}

                  <label className="flex items-center gap-2 text-xs text-slate-700 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={deleteZipAfterSuccess}
                      onChange={(e) => setDeleteZipAfterSuccess(e.target.checked)}
                      className="rounded border-slate-300 text-indigo-600 focus:ring-indigo-500"
                    />
                    Hapus file ZIP ini dari {selectedZip.source === 'downloads' ? 'folder Downloads/' : 'penyimpanan upload'} setelah commit &amp; push berhasil
                  </label>

                  {/* Deterministic Non-AI Conventional Commit Subject + Body */}
                  <div className="space-y-2">
                    <div>
                      <label htmlFor="zip-commit-msg" className="block text-xs font-semibold text-slate-800 mb-1">
                        Pesan Commit Otomatis — Non-AI Conventional Commit (bisa diedit)
                      </label>
                      <input
                        id="zip-commit-msg"
                        type="text"
                        value={commitMessage}
                        onChange={(e) => setCommitMessage(e.target.value)}
                        className="w-full rounded-xl bg-white/90 border border-slate-200 px-3 py-2 font-mono text-xs text-slate-900 focus:outline-none focus:ring-2 focus:ring-indigo-400"
                      />
                    </div>
                    <div>
                      <label htmlFor="zip-commit-body" className="block text-[11px] font-semibold text-slate-600 mb-1">
                        Ringkasan Detail Commit (opsional)
                      </label>
                      <textarea
                        id="zip-commit-body"
                        rows={4}
                        value={commitBody}
                        onChange={(e) => setCommitBody(e.target.value)}
                        className="w-full rounded-xl bg-white/85 border border-slate-200 px-3 py-2 font-mono text-[11px] text-slate-800 focus:outline-none focus:ring-2 focus:ring-indigo-400"
                      />
                    </div>
                  </div>

                  {/* Push Target + Explicit User Push Button */}
                  <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pt-1">
                    <div className="flex items-center gap-2 text-xs">
                      <span className="font-semibold text-slate-700">Push ke:</span>
                      <select
                        value={pushTargets}
                        onChange={(e) => setPushTargets(e.target.value as 'both' | 'github' | 'gitlab')}
                        className="rounded-lg bg-white/85 border border-slate-200 px-2.5 py-1.5 text-xs text-slate-900"
                      >
                        {diff.hasGithub && diff.hasGitlab && <option value="both">GitHub &amp; GitLab</option>}
                        {diff.hasGithub && <option value="github">GitHub saja</option>}
                        {diff.hasGitlab && <option value="gitlab">GitLab saja</option>}
                      </select>
                    </div>

                    <button
                      type="button"
                      disabled={
                        pushing ||
                        (pushTargets === 'both' && Boolean(diff.divergedWarning)) ||
                        (diff.addedCount === 0 &&
                          diff.modifiedCount === 0 &&
                          (!includeDeletes || diff.deletedCount === 0) &&
                          (!purgeExcludedFromGit ||
                            ((diff.trackedExcludedCount ?? 0) === 0 &&
                              (diff.missingGitignorePatterns?.length ?? 0) === 0)))
                      }
                      onClick={handleCommitAndPush}
                      className="inline-flex items-center justify-center gap-2 px-5 py-2.5 rounded-full bg-indigo-600 text-white text-xs font-semibold hover:bg-indigo-700 disabled:opacity-45 cursor-pointer shadow-sm"
                    >
                      <Send className={`w-3.5 h-3.5 ${pushing ? 'animate-pulse' : ''}`} />
                      {pushing ? 'Melakukan Commit & Push...' : 'Commit & Push Sekarang'}
                    </button>
                  </div>
                </div>
              )}
            </div>
          )}

          {/* Remembered Filename Patterns */}
          <div className="glass-card rounded-[24px] p-5 flex flex-col gap-3">
            <div className="flex items-center justify-between gap-2">
              <h2 className="font-display text-sm font-bold text-slate-900">
                Memori Pola Nama File ZIP ({patterns.length})
              </h2>
              <span className="text-[11px] text-slate-500">Digunakan otomatis untuk export berikutnya</span>
            </div>

            {patterns.length === 0 ? (
              <p className="text-xs text-slate-500">
                Belum ada pola tersimpan. Saat Anda mengonfirmasi kecocokan file ZIP, format nama file akan diingat di sini.
              </p>
            ) : (
              <div className="divide-y divide-slate-200/60">
                {patterns.map((p) => (
                  <div key={p.id} className="py-2 flex items-center justify-between gap-3 text-xs">
                    <div className="min-w-0">
                      <span className="font-mono font-semibold text-slate-900">{p.stemPattern}_*.zip</span>
                      <span className="mx-2 text-slate-400">→</span>
                      <span className="font-semibold text-indigo-700">{p.repoName}</span>
                    </div>
                    <button
                      type="button"
                      onClick={() => handleDeletePattern(p.id)}
                      title="Hapus pola yang diingat"
                      className="p-1 text-slate-400 hover:text-rose-600 cursor-pointer"
                    >
                      <XCircle className="w-4 h-4" />
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
