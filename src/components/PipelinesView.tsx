import { ExternalLink, RefreshCw, Workflow } from 'lucide-react';
import React, { useMemo, useState } from 'react';
import {
  Bar,
  BarChart,
  CartesianGrid,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { formatRelativeTime, safeExternalUrl } from '../api';
import type { NavPage, PipelineRunRow, StatsResponse } from '../types';
import { GitHubMark, GitLabMark } from './BrandIcons';

interface PipelinesViewProps {
  stats: StatsResponse;
  runs: PipelineRunRow[];
  isLoading: boolean;
  onRefresh: () => Promise<void>;
  onNavigate: (page: NavPage) => void;
}

export function PipelinesView({
  stats,
  runs,
  isLoading,
  onRefresh,
  onNavigate,
}: PipelinesViewProps) {
  const [platform, setPlatform] = useState<'all' | 'github' | 'gitlab'>('all');

  const filtered = useMemo(() => {
    if (platform === 'all') return runs;
    return runs.filter((r) => r.platform === platform);
  }, [runs, platform]);

  const statusText = (s: PipelineRunRow['status']) => {
    switch (s) {
      case 'success':
        return 'text-emerald-700';
      case 'failed':
        return 'text-rose-700';
      case 'running':
        return 'text-indigo-700';
      case 'cancelled':
        return 'text-slate-500';
      default:
        return 'text-amber-700';
    }
  };

  return (
    <div className="flex flex-col gap-5">
      <div className="flex flex-col md:flex-row md:items-end justify-between gap-4">
        <div>
          <h1 className="font-display text-2xl font-bold tracking-tight text-slate-900">
            CI/CD Pipelines Comparison
          </h1>
          <p className="text-sm text-slate-600 mt-1">
            Side-by-side health of GitHub Actions workflow runs and GitLab CI/CD pipelines across your repositories.
          </p>
        </div>

        <button
          type="button"
          onClick={onRefresh}
          disabled={isLoading}
          className="inline-flex items-center gap-2 px-4 py-2 rounded-full glass-pill-control text-xs font-semibold text-slate-800 hover:bg-white/90 transition-colors whitespace-nowrap self-start md:self-auto cursor-pointer"
        >
          <RefreshCw className={`w-3.5 h-3.5 ${isLoading ? 'animate-spin' : ''}`} />
          Refresh Pipelines
        </button>
      </div>

      {/* KPI Comparison Row */}
      <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
        <div className="glass-card rounded-[22px] p-5">
          <div className="text-xs font-semibold text-slate-600">Combined Pass Rate</div>
          <div className="font-display text-3xl font-bold text-slate-900 mt-1.5 tabular-nums">
            {stats.pipelines.combinedSuccessRate !== null ? `${stats.pipelines.combinedSuccessRate}%` : '—'}
          </div>
          <div className="text-xs text-slate-500 mt-1 tabular-nums">
            Across {runs.length} recent indexed runs
          </div>
        </div>

        <div className="glass-card rounded-[22px] p-5">
          <div className="flex items-center gap-1.5 text-xs font-semibold text-slate-700">
            <GitHubMark className="w-3.5 h-3.5 text-slate-900" />
            GitHub Actions
          </div>
          <div className="font-display text-3xl font-bold text-indigo-900 mt-1.5 tabular-nums">
            {stats.pipelines.github.totalRuns}
          </div>
          <div className="text-xs text-slate-500 mt-1 tabular-nums">
            {stats.pipelines.github.successRate !== null
              ? `${stats.pipelines.github.successRate}% pass rate`
              : 'No completed workflow runs'}
          </div>
        </div>

        <div className="glass-card rounded-[22px] p-5">
          <div className="flex items-center gap-1.5 text-xs font-semibold text-slate-700">
            <GitLabMark className="w-3.5 h-3.5" />
            GitLab CI/CD
          </div>
          <div className="font-display text-3xl font-bold text-orange-800 mt-1.5 tabular-nums">
            {stats.pipelines.gitlab.totalRuns}
          </div>
          <div className="text-xs text-slate-500 mt-1 tabular-nums">
            {stats.pipelines.gitlab.successRate !== null
              ? `${stats.pipelines.gitlab.successRate}% pass rate`
              : 'No completed pipeline jobs'}
          </div>
        </div>
      </div>

      {/* 12-day comparative chart */}
      <div className="glass-card rounded-[24px] p-5">
        <div className="flex items-center justify-between mb-4">
          <div className="text-sm font-semibold text-slate-900">12-Day Execution Distribution</div>
          <div className="flex items-center gap-4 text-xs text-slate-600">
            <span className="inline-flex items-center gap-1.5">
              <span className="w-2.5 h-2.5 rounded-sm bg-violet-600" /> GitHub Actions
            </span>
            <span className="inline-flex items-center gap-1.5">
              <span className="w-2.5 h-2.5 rounded-sm bg-orange-500" /> GitLab CI/CD
            </span>
          </div>
        </div>
        <div className="h-56 w-full">
          <ResponsiveContainer width="100%" height="100%">
            <BarChart data={stats.pipelines.dailySeries} margin={{ top: 8, right: 8, left: -16, bottom: 0 }}>
              <CartesianGrid strokeDasharray="3 3" stroke="rgba(148,163,184,0.28)" vertical={false} />
              <XAxis dataKey="label" tick={{ fontSize: 11, fill: '#475569' }} axisLine={false} tickLine={false} />
              <YAxis allowDecimals={false} tick={{ fontSize: 11, fill: '#475569' }} axisLine={false} tickLine={false} />
              <Tooltip
                contentStyle={{
                  borderRadius: '12px',
                  border: '1px solid rgba(255,255,255,0.9)',
                  background: 'rgba(255,255,255,0.95)',
                  fontSize: '12px',
                }}
              />
              <Bar dataKey="github" name="GitHub Actions" fill="#7c3aed" radius={[4, 4, 0, 0]} />
              <Bar dataKey="gitlab" name="GitLab CI/CD" fill="#f97316" radius={[4, 4, 0, 0]} />
            </BarChart>
          </ResponsiveContainer>
        </div>
      </div>

      {/* Filter & Run History Table */}
      <div className="glass-card rounded-[24px] overflow-hidden">
        <div className="px-5 py-3.5 border-b border-slate-200/70 flex items-center justify-between gap-3">
          <div className="text-sm font-semibold text-slate-900">Recent Pipeline Runs</div>
          <div className="flex items-center gap-1 p-1 rounded-xl bg-white/55">
            {(['all', 'github', 'gitlab'] as const).map((tab) => (
              <button
                key={tab}
                type="button"
                onClick={() => setPlatform(tab)}
                className={`px-3 py-1 rounded-lg text-xs font-medium capitalize transition-colors cursor-pointer ${
                  platform === tab ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                {tab}
              </button>
            ))}
          </div>
        </div>

        {runs.length === 0 ? (
          <div className="py-14 px-6 text-center flex flex-col items-center gap-3">
            <Workflow className="w-9 h-9 text-slate-400" />
            <div className="font-display text-base font-bold text-slate-900">No CI/CD runs recorded yet</div>
            <p className="text-sm text-slate-600 max-w-md">
              Once your GitHub and GitLab PATs are verified, recent Actions workflows and GitLab pipelines appear here automatically.
            </p>
            <button
              type="button"
              onClick={() => onNavigate('settings')}
              className="mt-1 px-4 py-2 rounded-full bg-slate-900 text-white text-xs font-semibold hover:bg-slate-800 transition-colors cursor-pointer"
            >
              Open Settings
            </button>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-slate-200/60 text-[11.5px] font-semibold text-slate-500">
                  <th className="py-3 px-4">Platform</th>
                  <th className="py-3 px-4">Repository</th>
                  <th className="py-3 px-4">Workflow / Pipeline</th>
                  <th className="py-3 px-4">Branch</th>
                  <th className="py-3 px-4">Status</th>
                  <th className="py-3 px-4 text-right">Duration</th>
                  <th className="py-3 px-4 text-right">Started</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200/50 text-xs">
                {filtered.map((run) => (
                  <tr key={run.id} className="hover:bg-white/45 transition-colors">
                    <td className="py-3 px-4 whitespace-nowrap">
                      <span className="inline-flex items-center gap-1.5 font-medium text-slate-800">
                        {run.platform === 'github' ? (
                          <GitHubMark className="w-3.5 h-3.5 text-slate-900" />
                        ) : (
                          <GitLabMark className="w-3.5 h-3.5" />
                        )}
                        {run.platform === 'github' ? 'GitHub' : 'GitLab'}
                      </span>
                    </td>
                    <td className="py-3 px-4 font-medium text-slate-900 whitespace-nowrap">{run.repoFullName}</td>
                    <td className="py-3 px-4 whitespace-nowrap">
                      {safeExternalUrl(run.url) ? (
                        <a
                          href={safeExternalUrl(run.url)!}
                          target="_blank"
                          rel="noreferrer"
                          className="text-slate-800 hover:text-indigo-700 inline-flex items-center gap-1"
                        >
                          {run.workflowName}
                          <ExternalLink className="w-3 h-3 opacity-50" />
                        </a>
                      ) : (
                        run.workflowName
                      )}
                    </td>
                    <td className="py-3 px-4 font-mono text-[11px] text-slate-600 whitespace-nowrap tabular-nums">
                      {run.branch}
                      {run.commitSha ? ` · ${run.commitSha}` : ''}
                    </td>
                    <td className="py-3 px-4 whitespace-nowrap">
                      <span className={`font-semibold capitalize ${statusText(run.status)}`}>{run.status}</span>
                    </td>
                    <td className="py-3 px-4 text-right font-mono text-[11px] text-slate-600 tabular-nums whitespace-nowrap">
                      {run.durationSeconds != null ? `${run.durationSeconds}s` : '—'}
                    </td>
                    <td className="py-3 px-4 text-right font-mono text-[11px] text-slate-600 tabular-nums whitespace-nowrap">
                      {formatRelativeTime(run.createdAt)}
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
