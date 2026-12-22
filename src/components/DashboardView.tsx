import {
  ArrowUpRight,
  Database,
  Globe,
  Lock,
  RefreshCw,
} from 'lucide-react';
import React from 'react';
import { Cell, Pie, PieChart, ResponsiveContainer, Tooltip } from 'recharts';
import { formatRelativeTime } from '../api';
import type { NavPage, SettingsResponse, StatsResponse } from '../types';
import { GitHubMark, GitLabMark } from './BrandIcons';
import { InfinityVisualizer } from './InfinityVisualizer';

interface DashboardViewProps {
  stats: StatsResponse;
  settings: SettingsResponse | null;
  isSyncing: boolean;
  onNavigate: (page: NavPage) => void;
  onSyncAll: () => void;
}

function PillGradientBars({
  values,
  gradientId,
  fromColor,
  toColor,
  idleOpacity,
  label,
}: {
  values: number[];
  gradientId: string;
  fromColor: string;
  toColor: string;
  idleOpacity: number;
  label: string;
}) {
  const hasRealData = values.some((v) => v > 0);
  const maxVal = hasRealData ? Math.max(...values, 1) : 100;
  // When empty, show soft low-contrast translucent silhouettes (no fake numbers displayed)
  const heights = hasRealData
    ? values.map((v) => Math.max(14, Math.round((v / maxVal) * 100)))
    : [30, 44, 24, 62, 42, 54, 34, 72, 48, 38, 60, 32];

  const barStep = 10;
  const totalW = heights.length * barStep;

  return (
    <svg
      viewBox={`0 0 ${totalW} 62`}
      preserveAspectRatio="none"
      className="w-full h-[56px] overflow-visible"
      role="img"
      aria-label={label}
    >
      <defs>
        <linearGradient id={gradientId} x1="0" y1="62" x2="0" y2="0" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor={fromColor} />
          <stop offset="100%" stopColor={toColor} />
        </linearGradient>
      </defs>
      {heights.map((pct, i) => {
        const barH = Math.max(8, (pct / 100) * 56);
        const y = 59 - barH;
        return (
          <rect
            key={i}
            x={i * barStep + 1.5}
            y={y}
            width="6.5"
            height={barH}
            rx="3.25"
            fill={`url(#${gradientId})`}
            opacity={hasRealData ? 0.96 : idleOpacity}
          >
            {hasRealData && <title>{`${values[i]} runs`}</title>}
          </rect>
        );
      })}
    </svg>
  );
}

export function DashboardView({
  stats,
  settings,
  isSyncing,
  onNavigate,
}: DashboardViewProps) {
  const { counts, pipelines, engine, lastSyncLog, syncFidelity } = stats;
  const totalPublic = counts.github.public + counts.gitlab.public;
  const totalPrivate = counts.github.private + counts.gitlab.private;
  const hasAnyTokens = Boolean(settings?.github.configured || settings?.gitlab.configured);
  const bothConnected = Boolean(settings?.github.connected && settings?.gitlab.connected);

  // Clean single status pill matching exact mockup serenity
  let statusText = 'Status: Awaiting PAT Setup';
  let statusBg = 'bg-[#fff3d6]/88 text-[#714500] border-white/85';
  let statusDot = 'bg-[#f59e0b]';
  if (isSyncing || engine.state === 'syncing') {
    statusText = engine.activeRepo ? `Status: Syncing ${engine.activeRepo}...` : 'Status: Syncing...';
    statusBg = 'bg-indigo-100/85 text-indigo-900 border-white/85';
    statusDot = 'bg-indigo-500';
  } else if (engine.state === 'error') {
    statusText = 'Status: Sync Error Detected';
    statusBg = 'bg-rose-100/85 text-rose-900 border-white/85';
    statusDot = 'bg-rose-500';
  } else if (counts.synced > 0) {
    statusText = `Status: ${counts.synced} Repos Synced (${counts.conflicts === 0 ? 'Optimal' : `${counts.conflicts} Conflicts`})`;
    statusBg = 'bg-[#d8f3df]/88 text-[#134e2a] border-white/85';
    statusDot = 'bg-[#22c55e]';
  } else if (bothConnected) {
    statusText = 'Status: Idle — Ready to Mirror';
    statusBg = 'bg-[#d8f3df]/85 text-[#134e2a] border-white/85';
    statusDot = 'bg-[#22c55e]';
  } else if (hasAnyTokens) {
    statusText = 'Status: Idle — Verify Both Tokens';
    statusBg = 'bg-[#fff3d6]/88 text-[#714500] border-white/85';
    statusDot = 'bg-[#f59e0b]';
  }

  // Real donut breakdown data
  const rawDonut = [
    { name: 'GitHub Public', value: counts.github.public, color: '#6366f1' },
    { name: 'GitHub Private', value: counts.github.private, color: '#a855f7' },
    { name: 'GitLab Private', value: counts.gitlab.private, color: '#ec4899' },
    { name: 'GitLab Public', value: counts.gitlab.public, color: '#f97316' },
  ].filter((d) => d.value > 0);

  const hasDonutData = rawDonut.length > 0;
  const donutData = hasDonutData
    ? rawDonut
    : [
        { name: 'GitHub Public', value: 28, color: 'rgba(99, 102, 241, 0.56)' },
        { name: 'GitHub Private', value: 22, color: 'rgba(168, 85, 247, 0.5)' },
        { name: 'GitLab Private', value: 24, color: 'rgba(236, 72, 153, 0.48)' },
        { name: 'GitLab Public', value: 26, color: 'rgba(249, 115, 22, 0.54)' },
      ];

  const ghDailyValues = pipelines.dailySeries.map((d) => d.github);
  const glDailyValues = pipelines.dailySeries.map((d) => d.gitlab);

  return (
    <div className="flex flex-col gap-5">
      {/* Main Layered Stage matching exact mockup overlapping geometry */}
      <div className="relative flex flex-col lg:flex-row justify-between gap-6 lg:gap-0 lg:min-h-[590px]">
        {/* Layer 0: Giant Open-Eye Diagonal 3D Infinity Conduit sweeping behind cards */}
        <div className="hidden lg:flex absolute -left-6 -right-6 -top-5 -bottom-3 items-center justify-center z-0 pointer-events-none">
          <div className="w-[96%] max-w-[1070px] h-full flex items-center justify-center lg:translate-x-2">
            <InfinityVisualizer
              stats={stats}
              isSyncing={isSyncing || engine.state === 'syncing'}
              onSelectPlatform={() => onNavigate('repositories')}
            />
          </div>
        </div>

        {/* Layer 1: Left Column — Hero Typography (Top) + Active Sync Pipeline Card (Bottom) */}
        <div className="relative z-10 flex flex-col justify-between gap-8 lg:w-[305px] xl:w-[325px] shrink-0 pt-2">
          {/* Hero Text Block */}
          <div className="flex flex-col gap-4 pl-1">
            <h1 className="font-display text-[clamp(2.6rem,4vw,3.75rem)] font-bold tracking-[-0.04em] leading-[1.01] text-[#0b1120]">
              Syncing
              <br />
              without
              <br />
              boundaries.
            </h1>

            <p className="text-[14.5px] leading-[1.48] text-slate-700/95 max-w-[29ch]">
              Real-time bidirectional synchronization between GitHub and GitLab. Mirroring
              repositories, actions, and CI/CD pipelines.
            </p>

            <div className="pt-1">
              <div
                className={`inline-flex items-center gap-2 px-3.5 py-1.5 rounded-full border text-[12px] font-medium shadow-xs backdrop-blur-md ${statusBg}`}
              >
                <span className={`w-2 h-2 rounded-full ${statusDot}`} aria-hidden="true" />
                <span className="whitespace-nowrap">{statusText}</span>
              </div>
            </div>
          </div>

          {/* Left Lower Floating Card: Active Sync Pipeline */}
          <div className="glass-card rounded-[26px] p-5 w-full lg:w-[286px] xl:w-[292px] lg:ml-1 xl:ml-2 overflow-hidden">
            <div className="flex items-center justify-between gap-2 mb-3">
              <div className="flex items-center gap-2 text-[13px] font-semibold text-slate-700">
                <RefreshCw
                  className={`w-3.5 h-3.5 text-slate-600 ${isSyncing ? 'animate-spin' : ''}`}
                />
                <span>Active Sync Pipeline</span>
              </div>
              <button
                type="button"
                onClick={() => onNavigate('repositories')}
                aria-label="View repository mappings"
                className="w-7 h-7 rounded-full bg-slate-900/[0.05] hover:bg-slate-900/[0.1] flex items-center justify-center text-slate-700 transition-colors cursor-pointer"
              >
                <ArrowUpRight className="w-3.5 h-3.5" />
              </button>
            </div>

            <div className="font-display text-[21px] font-bold tracking-[-0.02em] text-[#0b1120] leading-tight tabular-nums">
              {counts.totalTracked} Repos Total
            </div>
            <div className="text-[12px] text-slate-600 mt-0.5 tabular-nums">
              {counts.github.total} GitHub ⇄ {counts.gitlab.total} GitLab
            </div>

            {/* Soft rounded split stat boxes matching mockup */}
            <div className="grid grid-cols-2 gap-2.5 mt-3.5">
              <div className="rounded-[14px] bg-indigo-100/58 border border-white/85 px-3 py-2 backdrop-blur-sm">
                <div className="flex items-center gap-1.5 text-[11.5px] font-bold text-slate-800 tabular-nums whitespace-nowrap">
                  <Globe className="w-3.5 h-3.5 text-indigo-600 shrink-0" />
                  <span>{totalPublic} Public</span>
                </div>
                <div className="text-[10px] text-slate-600 mt-0.5 tabular-nums whitespace-nowrap">
                  {counts.github.public} GH | {counts.gitlab.public} GL
                </div>
              </div>

              <div className="rounded-[14px] bg-orange-100/54 border border-white/85 px-3 py-2 backdrop-blur-sm">
                <div className="flex items-center gap-1.5 text-[11.5px] font-bold text-slate-800 tabular-nums whitespace-nowrap">
                  <Lock className="w-3.5 h-3.5 text-orange-600 shrink-0" />
                  <span>{totalPrivate} Private</span>
                </div>
                <div className="text-[10px] text-slate-600 mt-0.5 tabular-nums whitespace-nowrap">
                  {counts.github.private} GH | {counts.gitlab.private} GL
                </div>
              </div>
            </div>

            {/* Contained edge-to-edge animated branch-flow diagram (zero clipping on GitHub/GitLab icons!) */}
            <div className="flex items-center gap-2 mt-4 pt-2 w-full min-w-0">
              <div className="flex flex-col gap-3 shrink-0">
                <GitHubMark className="w-[18px] h-[18px] text-slate-900" />
                <GitHubMark className="w-[18px] h-[18px] text-slate-900" />
              </div>

              <div className="relative flex-1 min-w-0 h-[48px]">
                <svg
                  viewBox="0 0 180 48"
                  preserveAspectRatio="none"
                  className="w-full h-full block"
                  aria-hidden="true"
                >
                  {/* GitHub converging splines */}
                  <path
                    d="M 4 10 C 38 10, 46 24, 78 24"
                    fill="none"
                    stroke="#6366f1"
                    strokeWidth="2"
                    strokeLinecap="round"
                  />
                  <path
                    d="M 4 38 C 38 38, 46 24, 78 24"
                    fill="none"
                    stroke="#6366f1"
                    strokeWidth="2"
                    strokeLinecap="round"
                  />
                  <path
                    d="M 4 10 C 38 10, 46 24, 78 24"
                    fill="none"
                    stroke="#e0e7ff"
                    strokeWidth="2.4"
                    strokeLinecap="round"
                    strokeDasharray="16 60"
                    className="branch-flow-dash"
                  />

                  {/* GitLab diverging splines */}
                  <path
                    d="M 102 24 C 134 24, 142 10, 176 10"
                    fill="none"
                    stroke="#f97316"
                    strokeWidth="2"
                    strokeLinecap="round"
                  />
                  <path
                    d="M 102 24 C 134 24, 142 38, 176 38"
                    fill="none"
                    stroke="#f97316"
                    strokeWidth="2"
                    strokeLinecap="round"
                  />
                  <path
                    d="M 102 24 C 134 24, 142 38, 176 38"
                    fill="none"
                    stroke="#ffedd5"
                    strokeWidth="2.4"
                    strokeLinecap="round"
                    strokeDasharray="16 60"
                    className="branch-flow-dash"
                  />
                </svg>

                {/* Crisp HTML circular nodes — mathematically immune to SVG aspect-ratio squishing! */}
                <span
                  aria-hidden="true"
                  className="pointer-events-none absolute -translate-x-1/2 -translate-y-1/2 w-[18px] h-[18px] rounded-full bg-indigo-400/28 flex items-center justify-center"
                  style={{ left: `${(78 / 180) * 100}%`, top: '50%' }}
                >
                  <span className="w-[9px] h-[9px] rounded-full bg-indigo-500 shadow-[0_0_8px_rgba(99,102,241,0.45)]" />
                </span>
                <span
                  aria-hidden="true"
                  className="pointer-events-none absolute -translate-x-1/2 -translate-y-1/2 w-[18px] h-[18px] rounded-full bg-orange-400/28 flex items-center justify-center"
                  style={{ left: `${(102 / 180) * 100}%`, top: '50%' }}
                >
                  <span className="w-[9px] h-[9px] rounded-full bg-orange-500 shadow-[0_0_8px_rgba(249,115,22,0.45)]" />
                </span>

                <span
                  aria-hidden="true"
                  className="pointer-events-none absolute -translate-x-1/2 -translate-y-1/2 w-[6px] h-[6px] rounded-full bg-indigo-600"
                  style={{ left: `${(4 / 180) * 100}%`, top: `${(10 / 48) * 100}%` }}
                />
                <span
                  aria-hidden="true"
                  className="pointer-events-none absolute -translate-x-1/2 -translate-y-1/2 w-[6px] h-[6px] rounded-full bg-indigo-600"
                  style={{ left: `${(4 / 180) * 100}%`, top: `${(38 / 48) * 100}%` }}
                />
                <span
                  aria-hidden="true"
                  className="pointer-events-none absolute -translate-x-1/2 -translate-y-1/2 w-[6px] h-[6px] rounded-full bg-orange-600"
                  style={{ left: `${(176 / 180) * 100}%`, top: `${(10 / 48) * 100}%` }}
                />
                <span
                  aria-hidden="true"
                  className="pointer-events-none absolute -translate-x-1/2 -translate-y-1/2 w-[6px] h-[6px] rounded-full bg-orange-600"
                  style={{ left: `${(176 / 180) * 100}%`, top: `${(38 / 48) * 100}%` }}
                />
              </div>

              <div className="flex flex-col gap-3 shrink-0">
                <GitLabMark className="w-[18px] h-[18px]" />
                <GitLabMark className="w-[18px] h-[18px]" />
              </div>
            </div>

            <div className="mt-3 pt-2.5 border-t border-slate-300/45 text-[11px] text-slate-600 flex items-center justify-center gap-2 tabular-nums whitespace-nowrap">
              <span>Last Sync: {formatRelativeTime(lastSyncLog?.createdAt)}</span>
              <span aria-hidden="true">·</span>
              <span className="font-medium text-slate-700">
                {counts.conflicts === 0 ? 'Conflict-Free' : `${counts.conflicts} Conflicts`}
              </span>
            </div>
          </div>
        </div>

        {/* Tablet/Mobile inline Infinity Visualizer (tight aspect ratio, zero giant blue void!) */}
        <div className="lg:hidden w-full">
          <InfinityVisualizer
            stats={stats}
            isSyncing={isSyncing || engine.state === 'syncing'}
            onSelectPlatform={() => onNavigate('repositories')}
          />
        </div>

        {/* Layer 1: Right Column — Stacked Frosted Glass Statistic Cards */}
        <div className="relative z-10 flex flex-col gap-5 justify-between lg:w-[292px] xl:w-[304px] shrink-0">
          {/* Card 1: CI/CD & Automation */}
          <div
            onClick={() => onNavigate('pipelines')}
            role="button"
            tabIndex={0}
            onKeyDown={(e) => {
              if (e.key === 'Enter' || e.key === ' ') onNavigate('pipelines');
            }}
            className="glass-card rounded-[26px] p-5 flex flex-col gap-3.5 cursor-pointer hover:bg-white/85 transition-colors"
          >
            <div className="flex items-center gap-2 text-[13px] font-semibold text-slate-700">
              <RefreshCw className="w-3.5 h-3.5 text-slate-600" />
              <span>CI/CD &amp; Automation</span>
            </div>

            <div>
              <div className="font-display text-[42px] font-bold tracking-[-0.03em] text-[#0b1120] leading-none tabular-nums">
                {pipelines.combinedSuccessRate !== null ? `${pipelines.combinedSuccessRate}%` : '—'}
              </div>
              <div className="text-[12px] text-slate-600 mt-1">
                {pipelines.combinedSuccessRate !== null
                  ? 'Sync Rate'
                  : 'Connect PATs for live runs'}
              </div>
            </div>

            <div className="grid grid-cols-2 gap-3.5 pt-0.5">
              <div>
                <div className="flex items-center gap-1.5 text-[11px] font-semibold text-slate-700">
                  <GitHubMark className="w-3.5 h-3.5 text-slate-900 shrink-0" />
                  <span className="truncate">GitHub Actions</span>
                </div>
                <div className="font-display text-[17px] font-bold text-[#0b1120] mt-1 tabular-nums leading-tight">
                  {pipelines.github.totalRuns.toLocaleString()} Runs
                </div>
                <div className="text-[11px] text-slate-600 tabular-nums mt-0.5">
                  {pipelines.github.successRate !== null
                    ? `${pipelines.github.successRate}% Success`
                    : 'No runs yet'}
                </div>
              </div>

              <div>
                <div className="flex items-center gap-1.5 text-[11px] font-semibold text-slate-700">
                  <GitLabMark className="w-3.5 h-3.5 shrink-0" />
                  <span className="truncate">GitLab CI/CD</span>
                </div>
                <div className="font-display text-[17px] font-bold text-[#0b1120] mt-1 tabular-nums leading-tight">
                  {pipelines.gitlab.totalRuns.toLocaleString()} Jobs
                </div>
                <div className="text-[11px] text-slate-600 tabular-nums mt-0.5">
                  {pipelines.gitlab.successRate !== null
                    ? `${pipelines.gitlab.successRate}% Success`
                    : 'No jobs yet'}
                </div>
              </div>
            </div>

            {/* Rounded gradient pill-cap vertical bar charts spanning full column width */}
            <div className="grid grid-cols-2 gap-3.5 pt-1">
              <PillGradientBars
                values={ghDailyValues}
                gradientId="gh-pill-grad"
                fromColor="#6366f1"
                toColor="#a855f7"
                idleOpacity={0.56}
                label="GitHub Actions recent daily runs"
              />
              <PillGradientBars
                values={glDailyValues}
                gradientId="gl-pill-grad"
                fromColor="#f97316"
                toColor="#ec4899"
                idleOpacity={0.56}
                label="GitLab CI/CD recent daily jobs"
              />
            </div>

            <div className="pt-2.5 border-t border-slate-300/45 text-[11px] text-slate-600 flex items-center justify-center gap-2 tabular-nums whitespace-nowrap">
              <span>Paired: {counts.paired}</span>
              <span aria-hidden="true">·</span>
              <span>
                {engine.syncIntervalMinutes === 0
                  ? 'Interval: Manual'
                  : `Auto: ${engine.syncIntervalMinutes}m${engine.nextScheduledRunAt ? ` (${engine.nextScheduledRunAt.slice(11, 16)} UTC)` : ''}`}
              </span>
            </div>
          </div>

          {/* Card 2: Repository & Pipeline Stats (read-only card with interactive Donut tooltips) */}
          <div className="glass-card rounded-[26px] p-5 flex flex-col gap-3">
            <div className="flex items-center gap-2 text-[13px] font-semibold text-slate-700">
              <Database className="w-3.5 h-3.5 text-slate-600" />
              <span>Repository &amp; Pipeline Stats</span>
            </div>

            <div className="grid grid-cols-[1fr_118px] gap-2 items-center">
              <div className="flex flex-col gap-2.5 min-w-0">
                <div>
                  <div className="font-display text-[38px] font-bold tracking-[-0.03em] text-[#0b1120] leading-none tabular-nums">
                    {counts.totalTracked}
                  </div>
                  <div className="text-[12px] text-slate-600 mt-1">Total Repositories</div>
                </div>

                <div className="space-y-2 text-[11px] leading-[1.3] text-slate-600 tabular-nums">
                  <div>
                    <div className="font-bold text-slate-900">GitHub</div>
                    <div>
                      {counts.github.total} Repos · {counts.github.public} Pub / {counts.github.private} Priv
                    </div>
                  </div>
                  <div>
                    <div className="font-bold text-slate-900">GitLab</div>
                    <div>
                      {counts.gitlab.total} Repos · {counts.gitlab.public} Pub / {counts.gitlab.private} Priv
                    </div>
                  </div>
                  <div>
                    <div className="font-bold text-slate-900">Actions vs CI/CD</div>
                    <div>
                      {pipelines.github.totalRuns.toLocaleString()} Runs vs {pipelines.gitlab.totalRuns.toLocaleString()} Jobs
                    </div>
                  </div>
                </div>
              </div>

              {/* Multi-segment Donut Chart with crisp frosted inner halo */}
              <div className="relative w-[118px] h-[118px] shrink-0">
                <ResponsiveContainer width="100%" height="100%">
                  <PieChart>
                    <Pie
                      data={donutData}
                      dataKey="value"
                      nameKey="name"
                      cx="50%"
                      cy="50%"
                      innerRadius={32}
                      outerRadius={54}
                      startAngle={90}
                      endAngle={-270}
                      paddingAngle={hasDonutData ? 2.5 : 2}
                      stroke="rgba(255,255,255,0.92)"
                      strokeWidth={1.6}
                    >
                      {donutData.map((entry, idx) => (
                        <Cell key={`${entry.name}-${idx}`} fill={entry.color} />
                      ))}
                    </Pie>
                    {hasDonutData && (
                      <Tooltip
                        contentStyle={{
                          borderRadius: '12px',
                          border: '1px solid rgba(255,255,255,0.9)',
                          background: 'rgba(255,255,255,0.96)',
                          fontSize: '11px',
                          padding: '5px 9px',
                        }}
                      />
                    )}
                  </PieChart>
                </ResponsiveContainer>
                <div
                  className="absolute inset-[29px] rounded-full bg-white/30 border border-white/75 pointer-events-none"
                  aria-hidden="true"
                />
              </div>
            </div>

            <div className="pt-2.5 border-t border-slate-300/45 text-[11px] text-slate-600 flex items-center justify-center gap-2 tabular-nums whitespace-nowrap">
              <span>Conflicts: {counts.conflicts}</span>
              <span aria-hidden="true">·</span>
              <span>
                Last Latency: {engine.lastLatencyMs != null ? `${engine.lastLatencyMs} ms` : '—'}
              </span>
            </div>
          </div>
        </div>
      </div>

      {/* Bottom Wide Banner: Multi-Platform Sync Analytics & Insight */}
      <div className="glass-banner rounded-[26px] px-6 py-4 min-h-[92px] flex flex-col md:flex-row items-start md:items-center justify-between gap-5">
        <div className="flex items-center gap-6 flex-1 min-w-0">
          {/* Smooth multi-layer translucent sine/area sparkline */}
          <svg
            viewBox="0 0 210 64"
            className="w-[185px] h-[56px] shrink-0 hidden sm:block wave-float-slow overflow-visible"
            aria-hidden="true"
          >
            <defs>
              <linearGradient id="bn-purple-stroke" x1="0" y1="0" x2="210" y2="0" gradientUnits="userSpaceOnUse">
                <stop offset="0%" stopColor="#6366f1" />
                <stop offset="52%" stopColor="#8b5cf6" />
                <stop offset="100%" stopColor="#d946ef" />
              </linearGradient>
              <linearGradient id="bn-orange-stroke" x1="0" y1="0" x2="210" y2="0" gradientUnits="userSpaceOnUse">
                <stop offset="0%" stopColor="#ec4899" />
                <stop offset="55%" stopColor="#fb923c" />
                <stop offset="100%" stopColor="#f97316" />
              </linearGradient>
              <linearGradient id="bn-purple-fill" x1="0" y1="10" x2="0" y2="62" gradientUnits="userSpaceOnUse">
                <stop offset="0%" stopColor="rgba(139,92,246,0.34)" />
                <stop offset="100%" stopColor="rgba(139,92,246,0)" />
              </linearGradient>
              <linearGradient id="bn-orange-fill" x1="0" y1="14" x2="0" y2="62" gradientUnits="userSpaceOnUse">
                <stop offset="0%" stopColor="rgba(251,146,60,0.28)" />
                <stop offset="100%" stopColor="rgba(251,146,60,0)" />
              </linearGradient>
            </defs>

            <path
              d="M 4 42 C 26 42, 34 16, 56 16 C 78 16, 86 48, 108 26 C 128 6, 140 44, 162 34 C 180 26, 192 22, 206 30 L 206 60 L 4 60 Z"
              fill="url(#bn-purple-fill)"
            />
            <path
              d="M 4 36 C 24 36, 38 48, 60 32 C 82 16, 98 18, 122 38 C 142 54, 164 16, 206 34 L 206 60 L 4 60 Z"
              fill="url(#bn-orange-fill)"
            />
            <path
              d="M 4 42 C 26 42, 34 16, 56 16 C 78 16, 86 48, 108 26 C 128 6, 140 44, 162 34 C 180 26, 192 22, 206 30"
              fill="none"
              stroke="url(#bn-purple-stroke)"
              strokeWidth="2.4"
              strokeLinecap="round"
            />
            <path
              d="M 4 36 C 24 36, 38 48, 60 32 C 82 16, 98 18, 122 38 C 142 54, 164 16, 206 34"
              fill="none"
              stroke="url(#bn-orange-stroke)"
              strokeWidth="2"
              strokeLinecap="round"
              opacity="0.92"
            />
          </svg>

          <div className="min-w-0">
            <div className="inline-flex items-center gap-1.5 text-[12px] font-semibold text-indigo-700/90">
              <span className="w-1.5 h-1.5 rounded-full bg-indigo-500" aria-hidden="true" />
              <span>Multi-Platform Sync Analytics</span>
            </div>
            <p className="text-[13.5px] leading-[1.45] text-slate-800 mt-1 max-w-[68ch] text-balance">
              {lastSyncLog
                ? `${lastSyncLog.message}${lastSyncLog.durationMs > 0 ? ` (${(lastSyncLog.durationMs / 1000).toFixed(1)}s)` : ''}`
                : hasAnyTokens
                  ? 'Tokens detected. Trigger a catalog refresh or manual sync to mirror your GitHub and GitLab repositories.'
                  : 'Connect your GitHub and GitLab Personal Access Tokens in Settings & PAT to begin real-time encrypted mirroring.'}
            </p>
          </div>
        </div>

        <div className="flex items-center gap-6 shrink-0 md:border-l md:border-slate-300/50 md:pl-7">
          <div>
            <div className="font-display text-[26px] font-bold tracking-[-0.02em] text-[#0b1120] leading-none tabular-nums">
              {syncFidelity !== null ? `${syncFidelity === 100 ? '+' : ''}${syncFidelity}%` : '—'}
            </div>
            <div className="text-[11px] text-slate-600 mt-1 whitespace-nowrap">Sync Fidelity</div>
          </div>

          <button
            type="button"
            onClick={() => onNavigate(hasAnyTokens ? 'logs' : 'settings')}
            className="pink-glass-pill inline-flex items-center gap-2 px-5 py-2.5 rounded-full text-[12.5px] font-semibold text-slate-900 transition-all duration-150 whitespace-nowrap cursor-pointer"
          >
            <ArrowUpRight className="w-3.5 h-3.5" />
            <span>{hasAnyTokens ? 'View Logs' : 'Open Settings'}</span>
          </button>
        </div>
      </div>
    </div>
  );
}
