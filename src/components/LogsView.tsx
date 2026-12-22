import { RefreshCw, ScrollText, Trash2 } from 'lucide-react';
import React, { useMemo, useState } from 'react';
import { api, formatRelativeTime } from '../api';
import type { SyncLogRow } from '../types';

interface LogsViewProps {
  logs: SyncLogRow[];
  isLoading: boolean;
  onRefresh: () => Promise<void>;
  onNotify: (msg: string, tone: 'success' | 'error' | 'info') => void;
}

export function LogsView({ logs, isLoading, onRefresh, onNotify }: LogsViewProps) {
  const [filter, setFilter] = useState<'all' | 'success' | 'conflict' | 'error' | 'info'>('all');
  const [clearing, setClearing] = useState(false);

  const filtered = useMemo(() => {
    if (filter === 'all') return logs;
    return logs.filter((l) => l.status === filter);
  }, [logs, filter]);

  const handleClear = async () => {
    setClearing(true);
    try {
      await api.clearLogs();
      onNotify('Audit logs cleared.', 'info');
      await onRefresh();
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Failed to clear logs', 'error');
    } finally {
      setClearing(false);
    }
  };

  const dirLabel = (dir: SyncLogRow['direction']) => {
    switch (dir) {
      case 'gh_to_gl':
        return 'GH → GL';
      case 'gl_to_gh':
        return 'GL → GH';
      case 'bidirectional':
        return 'GH ⇄ GL';
      default:
        return 'System';
    }
  };

  const statusTone = (status: SyncLogRow['status']) => {
    switch (status) {
      case 'success':
        return 'text-emerald-700';
      case 'conflict':
        return 'text-amber-700';
      case 'error':
        return 'text-rose-700';
      default:
        return 'text-slate-600';
    }
  };

  return (
    <div className="flex flex-col gap-5">
      <div className="flex flex-col md:flex-row md:items-end justify-between gap-4">
        <div>
          <h1 className="font-display text-2xl font-bold tracking-tight text-slate-900">
            Sync Logs &amp; Audit Trail
          </h1>
          <p className="text-sm text-slate-600 mt-1">
            Redacted execution history stored locally in SQLite. Personal Access Tokens are automatically scrubbed before persistence.
          </p>
        </div>

        <div className="flex items-center gap-2 self-start md:self-auto">
          <button
            type="button"
            onClick={onRefresh}
            disabled={isLoading}
            className="inline-flex items-center gap-1.5 px-4 py-2 rounded-full glass-pill-control text-xs font-semibold text-slate-800 hover:bg-white/90 transition-colors cursor-pointer"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${isLoading ? 'animate-spin' : ''}`} />
            Refresh
          </button>
          <button
            type="button"
            onClick={handleClear}
            disabled={clearing || logs.length === 0}
            className="inline-flex items-center gap-1.5 px-4 py-2 rounded-full bg-white/60 hover:bg-rose-50 border border-white/80 text-xs font-semibold text-rose-700 disabled:opacity-45 transition-colors cursor-pointer"
          >
            <Trash2 className="w-3.5 h-3.5" />
            Clear
          </button>
        </div>
      </div>

      {/* Filter Bar */}
      <div className="glass-card rounded-[20px] p-3 flex items-center justify-between gap-3 flex-wrap">
        <div className="flex items-center gap-1 p-1 rounded-xl bg-white/55">
          {(['all', 'success', 'conflict', 'error', 'info'] as const).map((tab) => (
            <button
              key={tab}
              type="button"
              onClick={() => setFilter(tab)}
              className={`px-3 py-1.5 rounded-lg text-xs font-medium capitalize transition-colors cursor-pointer ${
                filter === tab ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              {tab}
            </button>
          ))}
        </div>
        <div className="text-xs text-slate-600 tabular-nums px-2">
          Showing {filtered.length} entries
        </div>
      </div>

      {/* Audit Table */}
      <div className="glass-card rounded-[24px] overflow-hidden">
        {filtered.length === 0 ? (
          <div className="py-16 px-6 text-center flex flex-col items-center gap-2.5">
            <ScrollText className="w-9 h-9 text-slate-400" />
            <div className="font-display text-base font-bold text-slate-900">No sync events recorded</div>
            <p className="text-sm text-slate-600">
              Connection tests, catalog refreshes, conflicts, and mirror pushes will appear here.
            </p>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-slate-200/70 text-[11.5px] font-semibold text-slate-500">
                  <th className="py-3 px-4">Timestamp</th>
                  <th className="py-3 px-4">Status</th>
                  <th className="py-3 px-4">Direction</th>
                  <th className="py-3 px-4">Repository</th>
                  <th className="py-3 px-4">Message</th>
                  <th className="py-3 px-4 text-right">Commits</th>
                  <th className="py-3 px-4 text-right">Duration</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200/50 text-xs">
                {filtered.map((log) => (
                  <tr key={log.id} className="hover:bg-white/45 transition-colors">
                    <td className="py-3 px-4 font-mono text-[11px] text-slate-600 whitespace-nowrap tabular-nums">
                      <div>{new Date(log.createdAt).toISOString().replace('T', ' ').slice(0, 19)} UTC</div>
                      <div className="text-[10px] text-slate-400">{formatRelativeTime(log.createdAt)}</div>
                    </td>
                    <td className="py-3 px-4 whitespace-nowrap">
                      <span className={`font-semibold capitalize ${statusTone(log.status)}`}>{log.status}</span>
                    </td>
                    <td className="py-3 px-4 font-mono text-[11px] text-slate-700 whitespace-nowrap">
                      {dirLabel(log.direction)}
                    </td>
                    <td className="py-3 px-4 font-medium text-slate-900 whitespace-nowrap">
                      {log.repoName || '—'}
                    </td>
                    <td className="py-3 px-4 text-slate-800 max-w-md">
                      <div>{log.message}</div>
                      {log.details && (
                        <div className="font-mono text-[10.5px] text-slate-500 mt-1 break-all">{log.details}</div>
                      )}
                    </td>
                    <td className="py-3 px-4 text-right font-mono text-[11px] text-slate-700 tabular-nums whitespace-nowrap">
                      {log.commitsSynced > 0 ? log.commitsSynced : '—'}
                    </td>
                    <td className="py-3 px-4 text-right font-mono text-[11px] text-slate-600 tabular-nums whitespace-nowrap">
                      {log.durationMs > 0 ? `${(log.durationMs / 1000).toFixed(2)}s` : '—'}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}
