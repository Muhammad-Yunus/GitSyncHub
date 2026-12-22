import React from 'react';
import type { StatsResponse } from '../types';
import { GitHubMark, GitLabMark } from './BrandIcons';

interface InfinityVisualizerProps {
  stats: StatsResponse;
  isSyncing: boolean;
  onSelectPlatform: (platform: 'github' | 'gitlab') => void;
}

interface Pt {
  x: number;
  y: number;
}

/**
 * Exact CAD-grade diagonal figure-8 conduit geometry (G1 tangent-continuous arcs + internal bitangents):
 *   - Left eye center  (GitHub): L = (305, 368)
 *   - Right eye center (GitLab): R = (695, 222)
 *   - Base centerline radius:    r0 = 128
 *   - Half tube thickness:       32  (inner wall radius = 96, matching eye well r = 95.5)
 *   - Because rR(s) + rL(s) = (128+s) + (128-s) = 256 is invariant, every parallel optical
 *     fiber lane meets both circular lobes with 0.00° tangent error!
 */
const L: Pt = { x: 305, y: 368 };
const R: Pt = { x: 695, y: 222 };
const BASE_R = 128;

const dx = R.x - L.x; // 390
const dy = R.y - L.y; // -146
const D = Math.hypot(dx, dy); // 416.43
const BASE_ANGLE = Math.atan2(dy, dx); // -0.358 rad (-20.5°)
const ALPHA = Math.asin((2 * BASE_R) / D); // 0.662 rad (37.9°) — internal bitangent angle

// Angle of tangent line going LT_top -> RT_bot (front overpass: shallow top-left -> bottom-right)
const OVER_ANG = BASE_ANGLE + ALPHA;
const OVER_T: Pt = { x: Math.cos(OVER_ANG), y: Math.sin(OVER_ANG) };
// Unit normal pointing from R toward RT_bot (outward on R, inward on L)
const OVER_N: Pt = { x: -Math.sin(OVER_ANG), y: Math.cos(OVER_ANG) };

// Angle of tangent line going LT_bot -> RT_top (back underpass: steep bottom-left -> top-right)
const UNDER_ANG = BASE_ANGLE - ALPHA;
const UNDER_T: Pt = { x: Math.cos(UNDER_ANG), y: Math.sin(UNDER_ANG) };
// Unit normal pointing from R toward RT_top (outward on R, inward on L)
const UNDER_N: Pt = { x: Math.sin(UNDER_ANG), y: -Math.cos(UNDER_ANG) };

const fmt = (n: number) => n.toFixed(2);

function ptOffset(center: Pt, normal: Pt, dist: number): Pt {
  return { x: center.x + normal.x * dist, y: center.y + normal.y * dist };
}

function buildInfinityPath(s: number): string {
  const rR = BASE_R + s;
  const rL = BASE_R - s;
  const rtTop = ptOffset(R, UNDER_N, rR);
  const rtBot = ptOffset(R, OVER_N, rR);
  const ltTop = ptOffset(L, OVER_N, -rL);
  const ltBot = ptOffset(L, UNDER_N, -rL);
  return [
    `M ${fmt(rtTop.x)} ${fmt(rtTop.y)}`,
    `A ${fmt(rR)} ${fmt(rR)} 0 1 1 ${fmt(rtBot.x)} ${fmt(rtBot.y)}`,
    `L ${fmt(ltTop.x)} ${fmt(ltTop.y)}`,
    `A ${fmt(rL)} ${fmt(rL)} 0 1 0 ${fmt(ltBot.x)} ${fmt(ltBot.y)}`,
    'Z',
  ].join(' ');
}

function buildOverpassSegment(s: number, extend = 26): string {
  const rR = BASE_R + s;
  const rL = BASE_R - s;
  const ltTop = ptOffset(L, OVER_N, -rL);
  const rtBot = ptOffset(R, OVER_N, rR);
  // Follow the exact circular arc smoothly beyond the tangent points for seamless fade-in
  const angLt = Math.atan2(ltTop.y - L.y, ltTop.x - L.x);
  const angRt = Math.atan2(rtBot.y - R.y, rtBot.x - R.x);
  const dAngL = extend / rL;
  const dAngR = extend / rR;
  const pStart: Pt = {
    x: L.x + Math.cos(angLt - dAngL) * rL,
    y: L.y + Math.sin(angLt - dAngL) * rL,
  };
  const pEnd: Pt = {
    x: R.x + Math.cos(angRt - dAngR) * rR,
    y: R.y + Math.sin(angRt - dAngR) * rR,
  };
  return [
    `M ${fmt(pStart.x)} ${fmt(pStart.y)}`,
    `A ${fmt(rL)} ${fmt(rL)} 0 0 1 ${fmt(ltTop.x)} ${fmt(ltTop.y)}`,
    `L ${fmt(rtBot.x)} ${fmt(rtBot.y)}`,
    `A ${fmt(rR)} ${fmt(rR)} 0 0 0 ${fmt(pEnd.x)} ${fmt(pEnd.y)}`,
  ].join(' ');
}

// Compute exact perpendicular chrome collar placements on outer arcs
function collarPlacement(center: Pt, degFromCenter: number) {
  const rad = (degFromCenter * Math.PI) / 180;
  return {
    x: center.x + Math.cos(rad) * BASE_R,
    y: center.y + Math.sin(rad) * BASE_R,
    // Collar spans along the radial normal, so angle matches degFromCenter
    rot: degFromCenter,
  };
}

const TOP_COLLAR = collarPlacement(R, -92);
const BOT_COLLAR = collarPlacement(L, 96);

// Precompute concentric glass walls & fiber-optic lanes
const PATH_CENTER = buildInfinityPath(0);
const PATH_EDGE_POS = buildInfinityPath(28);
const PATH_EDGE_NEG = buildInfinityPath(-28);
const PATH_GLASS_INNER_A = buildInfinityPath(24.5);
const PATH_GLASS_INNER_B = buildInfinityPath(-24.5);

const LANE_1 = buildInfinityPath(-15);
const LANE_2 = buildInfinityPath(-6.5);
const LANE_3 = buildInfinityPath(2.5);
const LANE_4 = buildInfinityPath(11.5);
const LANE_5 = buildInfinityPath(18);

const OVER_CENTER = buildOverpassSegment(0, 34);
const OVER_EDGE_POS = buildOverpassSegment(28, 30);
const OVER_EDGE_NEG = buildOverpassSegment(-28, 30);
const OVER_INNER_A = buildOverpassSegment(24.5, 30);
const OVER_INNER_B = buildOverpassSegment(-24.5, 30);
const OVER_L1 = buildOverpassSegment(-15, 34);
const OVER_L2 = buildOverpassSegment(-6.5, 34);
const OVER_L3 = buildOverpassSegment(2.5, 34);
const OVER_L4 = buildOverpassSegment(11.5, 34);
const OVER_L5 = buildOverpassSegment(18, 34);

// Curved directional arrows tightly hugging the conduit like the reference mockup
const TOP_ARROW_ARC = 'M 426 168 C 460 98, 528 50, 616 36';
const TOP_TEXT_ARC = 'M 418 148 C 454 78, 522 34, 608 22';

const BOTTOM_ARROW_ARC = 'M 578 420 C 542 488, 476 534, 386 550';
const BOTTOM_TEXT_ARC = 'M 392 566 C 482 552, 554 504, 594 432';

// Exact tangent vectors kept for reference in mask coordinates
const MID_X = (L.x + R.x) / 2;
const MID_Y = (L.y + R.y) / 2;
const MASK_START: Pt = { x: MID_X - OVER_T.x * 165, y: MID_Y - OVER_T.y * 165 };
const MASK_END: Pt = { x: MID_X + OVER_T.x * 165, y: MID_Y + OVER_T.y * 165 };
const UNDER_SHADOW_N = { x: -OVER_T.y * 7, y: OVER_T.x * 7 };
// Use UNDER_T only for directional sanity (keeps TS clean)
void UNDER_T;

function ChromeCollar({ x, y, rot }: { x: number; y: number; rot: number }) {
  return (
    <g transform={`translate(${fmt(x)}, ${fmt(y)}) rotate(${rot})`}>
      {/* Cast shadow behind collar on glass */}
      <ellipse
        cx="2.5"
        cy="0"
        rx="33"
        ry="5.5"
        fill="none"
        stroke="rgba(30, 41, 82, 0.22)"
        strokeWidth="5.5"
      />
      {/* Back chrome edge */}
      <ellipse
        cx="0"
        cy="0"
        rx="32.5"
        ry="5.2"
        fill="none"
        stroke="url(#iv-chrome-dark)"
        strokeWidth="5.2"
      />
      {/* Front bright brushed-metallic glass band (top half wrapping cleanly over tube) */}
      <path
        d="M -32.5 0 A 32.5 5.2 0 0 1 32.5 0"
        fill="none"
        stroke="url(#iv-chrome-light)"
        strokeWidth="5"
        strokeLinecap="round"
      />
      {/* Razor specular chrome highlight */}
      <path
        d="M -31 -0.6 A 31 4.4 0 0 1 31 -0.6"
        fill="none"
        stroke="rgba(255, 255, 255, 0.96)"
        strokeWidth="1.5"
        strokeLinecap="round"
      />
      {/* Lower bevel line */}
      <path
        d="M -32 0.8 A 32 5.2 0 0 0 32 0.8"
        fill="none"
        stroke="rgba(100, 116, 139, 0.55)"
        strokeWidth="1.2"
      />
    </g>
  );
}

export function InfinityVisualizer({
  stats,
  isSyncing,
  onSelectPlatform,
}: InfinityVisualizerProps) {
  const gh = stats.counts.github;
  const gl = stats.counts.gitlab;
  const ghRuns = stats.pipelines.github.totalRuns;
  const glRuns = stats.pipelines.gitlab.totalRuns;
  const activeDir = stats.engine.activeDirection;

  const fastGhToGl =
    isSyncing && (activeDir === 'gh_to_gl' || activeDir === 'bidirectional' || !activeDir);
  const fastGlToGh =
    isSyncing && (activeDir === 'gl_to_gh' || activeDir === 'bidirectional' || !activeDir);

  return (
    <div className="relative w-full aspect-[1000/585] select-none pointer-events-none">
      <svg
        viewBox="0 0 1000 585"
        preserveAspectRatio="xMidYMid meet"
        className="w-full h-full overflow-visible"
        role="img"
        aria-label="Bidirectional GitHub and GitLab synchronization infinity conduit"
      >
        <defs>
          {/* Chromatic internal glass refraction wash (translucent — never opaque marker!) */}
          <linearGradient id="iv-glass-wash" x1="150" y1="450" x2="860" y2="120" gradientUnits="userSpaceOnUse">
            <stop offset="0%" stopColor="rgba(59, 130, 246, 0.42)" />
            <stop offset="28%" stopColor="rgba(99, 102, 241, 0.46)" />
            <stop offset="50%" stopColor="rgba(192, 132, 252, 0.46)" />
            <stop offset="70%" stopColor="rgba(244, 114, 182, 0.5)" />
            <stop offset="88%" stopColor="rgba(251, 146, 60, 0.56)" />
            <stop offset="100%" stopColor="rgba(253, 186, 116, 0.52)" />
          </linearGradient>

          {/* Cool -> warm continuous plasma fiber gradients */}
          <linearGradient id="iv-fiber-blue" x1="150" y1="470" x2="845" y2="145" gradientUnits="userSpaceOnUse">
            <stop offset="0%" stopColor="#2563eb" />
            <stop offset="26%" stopColor="#4f46e5" />
            <stop offset="49%" stopColor="#a855f7" />
            <stop offset="71%" stopColor="#ec4899" />
            <stop offset="100%" stopColor="#f97316" />
          </linearGradient>

          <linearGradient id="iv-fiber-warm" x1="855" y1="115" x2="155" y2="480" gradientUnits="userSpaceOnUse">
            <stop offset="0%" stopColor="#fb923c" />
            <stop offset="24%" stopColor="#f43f5e" />
            <stop offset="50%" stopColor="#d946ef" />
            <stop offset="76%" stopColor="#6366f1" />
            <stop offset="100%" stopColor="#38bdf8" />
          </linearGradient>

          <linearGradient id="iv-fiber-cyan" x1="145" y1="440" x2="855" y2="165" gradientUnits="userSpaceOnUse">
            <stop offset="0%" stopColor="#60a5fa" />
            <stop offset="35%" stopColor="#818cf8" />
            <stop offset="55%" stopColor="#e879f9" />
            <stop offset="80%" stopColor="#fb7185" />
            <stop offset="100%" stopColor="#fdba74" />
          </linearGradient>

          {/* Metallic glass tube casing shading */}
          <linearGradient id="iv-casing-rim" x1="150" y1="460" x2="850" y2="120" gradientUnits="userSpaceOnUse">
            <stop offset="0%" stopColor="rgba(79, 98, 158, 0.44)" />
            <stop offset="48%" stopColor="rgba(126, 98, 168, 0.36)" />
            <stop offset="100%" stopColor="rgba(180, 108, 86, 0.4)" />
          </linearGradient>

          {/* Seamless overpass mask aligned exactly with the front tangent line */}
          <linearGradient
            id="iv-overpass-fade"
            x1={fmt(MASK_START.x)}
            y1={fmt(MASK_START.y)}
            x2={fmt(MASK_END.x)}
            y2={fmt(MASK_END.y)}
            gradientUnits="userSpaceOnUse"
          >
            <stop offset="0%" stopColor="#000000" />
            <stop offset="18%" stopColor="#ffffff" />
            <stop offset="82%" stopColor="#ffffff" />
            <stop offset="100%" stopColor="#000000" />
          </linearGradient>
          <mask id="iv-overpass-mask" maskUnits="userSpaceOnUse" x="230" y="145" width="540" height="300">
            <rect x="230" y="145" width="540" height="300" fill="url(#iv-overpass-fade)" />
          </mask>

          {/* Chrome collar gradients */}
          <linearGradient id="iv-chrome-dark" x1="-33" y1="0" x2="33" y2="0" gradientUnits="userSpaceOnUse">
            <stop offset="0%" stopColor="#475569" />
            <stop offset="22%" stopColor="#cbd5e1" />
            <stop offset="50%" stopColor="#64748b" />
            <stop offset="78%" stopColor="#e2e8f0" />
            <stop offset="100%" stopColor="#475569" />
          </linearGradient>
          <linearGradient id="iv-chrome-light" x1="-33" y1="0" x2="33" y2="0" gradientUnits="userSpaceOnUse">
            <stop offset="0%" stopColor="rgba(148,163,184,0.8)" />
            <stop offset="26%" stopColor="rgba(255,255,255,0.98)" />
            <stop offset="50%" stopColor="rgba(203,213,225,0.88)" />
            <stop offset="74%" stopColor="rgba(255,255,255,0.98)" />
            <stop offset="100%" stopColor="rgba(148,163,184,0.75)" />
          </linearGradient>

          {/* Directional guide arrow gradients */}
          <linearGradient id="iv-arrow-top-grad" x1="408" y1="164" x2="594" y2="40" gradientUnits="userSpaceOnUse">
            <stop offset="0%" stopColor="#6366f1" />
            <stop offset="55%" stopColor="#ec4899" />
            <stop offset="100%" stopColor="#f97316" />
          </linearGradient>
          <linearGradient id="iv-arrow-bot-grad" x1="588" y1="424" x2="400" y2="548" gradientUnits="userSpaceOnUse">
            <stop offset="0%" stopColor="#f97316" />
            <stop offset="50%" stopColor="#c026d3" />
            <stop offset="100%" stopColor="#6366f1" />
          </linearGradient>

          {/* Frosted luminous circular eye wells snugly hugging inner glass wall (r = 96) */}
          <radialGradient id="iv-eye-gh" cx="50%" cy="34%" r="68%">
            <stop offset="0%" stopColor="rgba(255,255,255,0.92)" />
            <stop offset="68%" stopColor="rgba(244,247,255,0.72)" />
            <stop offset="92%" stopColor="rgba(219,228,255,0.48)" />
            <stop offset="100%" stopColor="rgba(165,180,252,0.3)" />
          </radialGradient>
          <radialGradient id="iv-eye-gl" cx="50%" cy="34%" r="68%">
            <stop offset="0%" stopColor="rgba(255,255,255,0.92)" />
            <stop offset="68%" stopColor="rgba(255,248,242,0.72)" />
            <stop offset="92%" stopColor="rgba(254,226,204,0.48)" />
            <stop offset="100%" stopColor="rgba(253,186,116,0.32)" />
          </radialGradient>

          <marker id="iv-head-orange" markerWidth="10" markerHeight="10" refX="7" refY="5" orient="auto">
            <path d="M 1 1 L 8.5 5 L 1 9 L 2.8 5 Z" fill="#f97316" />
          </marker>
          <marker id="iv-head-violet" markerWidth="10" markerHeight="10" refX="7" refY="5" orient="auto">
            <path d="M 1 1 L 8.5 5 L 1 9 L 2.8 5 Z" fill="#6366f1" />
          </marker>

          <path id="iv-top-label-arc" d={TOP_TEXT_ARC} />
          <path id="iv-bot-label-arc" d={BOTTOM_TEXT_ARC} />
        </defs>

        {/* 1. Ambient soft chromatic aura cast into the sunlit clouds */}
        <path
          d={PATH_CENTER}
          fill="none"
          stroke="url(#iv-fiber-blue)"
          strokeWidth="94"
          strokeLinejoin="round"
          opacity="0.1"
          transform="translate(0, 12)"
        />
        <path
          d={PATH_CENTER}
          fill="none"
          stroke="url(#iv-fiber-blue)"
          strokeWidth="70"
          strokeLinejoin="round"
          opacity="0.16"
          transform="translate(0, 6)"
        />

        {/* 2. Clear borosilicate glass tube outer casing (hollow look, NOT flat marker!) */}
        <path
          d={PATH_CENTER}
          fill="none"
          stroke="url(#iv-casing-rim)"
          strokeWidth="62"
          strokeLinejoin="round"
        />
        <path
          d={PATH_CENTER}
          fill="none"
          stroke="rgba(255, 255, 255, 0.86)"
          strokeWidth="57"
          strokeLinejoin="round"
        />
        <path
          d={PATH_CENTER}
          fill="none"
          stroke="rgba(232, 240, 255, 0.42)"
          strokeWidth="50"
          strokeLinejoin="round"
        />
        {/* Subtle translucent chromatic internal refraction wash */}
        <path
          d={PATH_CENTER}
          fill="none"
          stroke="url(#iv-glass-wash)"
          strokeWidth="47"
          strokeLinejoin="round"
        />

        {/* 3. Multi-strand crystalline fiber-optic core lanes */}
        <path d={LANE_1} fill="none" stroke="url(#iv-fiber-blue)" strokeWidth="7.5" opacity="0.55" />
        <path d={LANE_2} fill="none" stroke="url(#iv-fiber-cyan)" strokeWidth="9" opacity="0.48" />
        <path d={LANE_3} fill="none" stroke="url(#iv-fiber-warm)" strokeWidth="10" opacity="0.52" />
        <path d={LANE_4} fill="none" stroke="url(#iv-fiber-blue)" strokeWidth="7.5" opacity="0.5" />
        <path d={LANE_5} fill="none" stroke="url(#iv-fiber-warm)" strokeWidth="5.5" opacity="0.46" />

        {/* 4. Animated bidirectional plasma ribbons inside the glass bore */}
        <path
          d={LANE_1}
          fill="none"
          stroke="url(#iv-fiber-blue)"
          strokeWidth={fastGhToGl ? '6.5' : '5.2'}
          strokeLinecap="round"
          strokeDasharray="340 110 190 150"
          className={`stream-gh-gl ${fastGhToGl ? 'stream-fast' : ''}`}
          opacity="0.96"
        />
        <path
          d={LANE_3}
          fill="none"
          stroke="url(#iv-fiber-warm)"
          strokeWidth={fastGlToGh ? '6.5' : '5.2'}
          strokeLinecap="round"
          strokeDasharray="300 130 175 160"
          className={`stream-gl-gh ${fastGlToGh ? 'stream-fast' : ''}`}
          opacity="0.95"
        />
        <path
          d={LANE_4}
          fill="none"
          stroke="url(#iv-fiber-cyan)"
          strokeWidth="4.2"
          strokeLinecap="round"
          strokeDasharray="240 180 120 160"
          className={`stream-gh-gl ${fastGhToGl ? 'stream-fast' : ''}`}
          opacity="0.9"
        />

        {/* 5. Razor-crisp white caustic laser filaments */}
        <path
          d={LANE_2}
          fill="none"
          stroke="#ffffff"
          strokeWidth="2.8"
          strokeLinecap="round"
          strokeDasharray="170 250 70 300"
          className={`stream-gh-gl-comet ${fastGhToGl ? 'stream-fast' : ''}`}
          opacity="0.98"
        />
        <path
          d={LANE_4}
          fill="none"
          stroke="#fff7ed"
          strokeWidth="2.3"
          strokeLinecap="round"
          strokeDasharray="140 260 56 320"
          className={`stream-gl-gh-comet ${fastGlToGh ? 'stream-fast' : ''}`}
          opacity="0.94"
        />
        <path
          d={LANE_5}
          fill="none"
          stroke="rgba(255,255,255,0.8)"
          strokeWidth="1.4"
          opacity="0.72"
        />

        {/* 6. Crisp outer & inner glass wall highlight rims around the underpass & lobes */}
        <path d={PATH_EDGE_POS} fill="none" stroke="rgba(255, 255, 255, 0.94)" strokeWidth="2.2" />
        <path d={PATH_EDGE_NEG} fill="none" stroke="rgba(255, 255, 255, 0.9)" strokeWidth="2" />
        <path d={PATH_GLASS_INNER_A} fill="none" stroke="rgba(255, 255, 255, 0.72)" strokeWidth="1.1" />
        <path d={PATH_GLASS_INNER_B} fill="none" stroke="rgba(255, 255, 255, 0.72)" strokeWidth="1.1" />

        {/* 7. Seamless 3D Overpass Weave (LT_top -> RT_bot passing cleanly OVER LT_bot -> RT_top!) */}
        <g mask="url(#iv-overpass-mask)">
          {/* Real elevation shadow cast onto lower glass tube */}
          <path
            d={OVER_CENTER}
            fill="none"
            stroke="rgba(30, 41, 82, 0.2)"
            strokeWidth="66"
            transform={`translate(${fmt(UNDER_SHADOW_N.x)}, ${fmt(UNDER_SHADOW_N.y)})`}
          />
          <path
            d={OVER_CENTER}
            fill="none"
            stroke="rgba(30, 41, 82, 0.14)"
            strokeWidth="64"
            transform={`translate(${fmt(-UNDER_SHADOW_N.x * 0.45)}, ${fmt(-UNDER_SHADOW_N.y * 0.45)})`}
          />
          {/* Crystal glass pipe casing */}
          <path d={OVER_CENTER} fill="none" stroke="url(#iv-casing-rim)" strokeWidth="62" />
          <path d={OVER_CENTER} fill="none" stroke="rgba(255, 255, 255, 0.88)" strokeWidth="57" />
          <path d={OVER_CENTER} fill="none" stroke="rgba(232, 240, 255, 0.48)" strokeWidth="50" />
          <path d={OVER_CENTER} fill="none" stroke="url(#iv-glass-wash)" strokeWidth="47" />
          {/* Continuous plasma strands running cleanly inside the overpass */}
          <path d={OVER_L1} fill="none" stroke="url(#iv-fiber-blue)" strokeWidth="7.5" opacity="0.62" />
          <path d={OVER_L2} fill="none" stroke="url(#iv-fiber-cyan)" strokeWidth="9" opacity="0.55" />
          <path d={OVER_L3} fill="none" stroke="url(#iv-fiber-warm)" strokeWidth="10" opacity="0.58" />
          <path d={OVER_L4} fill="none" stroke="url(#iv-fiber-blue)" strokeWidth="7.5" opacity="0.55" />
          <path d={OVER_L5} fill="none" stroke="url(#iv-fiber-warm)" strokeWidth="5.5" opacity="0.5" />
          <path
            d={OVER_L1}
            fill="none"
            stroke="url(#iv-fiber-blue)"
            strokeWidth="5.2"
            strokeDasharray="110 38 72 44"
            className={`stream-gh-gl ${fastGhToGl ? 'stream-fast' : ''}`}
            opacity="0.96"
          />
          <path
            d={OVER_L3}
            fill="none"
            stroke="url(#iv-fiber-warm)"
            strokeWidth="5.2"
            strokeDasharray="96 42 64 48"
            className={`stream-gl-gh ${fastGlToGh ? 'stream-fast' : ''}`}
            opacity="0.95"
          />
          <path
            d={OVER_L2}
            fill="none"
            stroke="#ffffff"
            strokeWidth="2.8"
            strokeDasharray="58 84"
            className={`stream-gh-gl-comet ${fastGhToGl ? 'stream-fast' : ''}`}
            opacity="0.98"
          />
          <path
            d={OVER_L4}
            fill="none"
            stroke="#fff7ed"
            strokeWidth="2.2"
            strokeDasharray="48 92"
            className={`stream-gl-gh-comet ${fastGlToGh ? 'stream-fast' : ''}`}
            opacity="0.92"
          />
          {/* Razor glass edges seamlessly extending into the lobes */}
          <path d={OVER_EDGE_POS} fill="none" stroke="rgba(255, 255, 255, 0.96)" strokeWidth="2.3" />
          <path d={OVER_EDGE_NEG} fill="none" stroke="rgba(255, 255, 255, 0.94)" strokeWidth="2.1" />
          <path d={OVER_INNER_A} fill="none" stroke="rgba(255, 255, 255, 0.78)" strokeWidth="1.1" />
          <path d={OVER_INNER_B} fill="none" stroke="rgba(255, 255, 255, 0.78)" strokeWidth="1.1" />
        </g>

        {/* 8. Tangentially locked 3D brushed-chrome glass clasp collars */}
        <ChromeCollar x={TOP_COLLAR.x} y={TOP_COLLAR.y} rot={TOP_COLLAR.rot} />
        <ChromeCollar x={BOT_COLLAR.x} y={BOT_COLLAR.y} rot={BOT_COLLAR.rot} />

        {/* 9. Tightly hugging curved guide arrows + labels */}
        <path
          d={TOP_ARROW_ARC}
          fill="none"
          stroke="url(#iv-arrow-top-grad)"
          strokeWidth="2.1"
          strokeLinecap="round"
          markerEnd="url(#iv-head-orange)"
          opacity="0.92"
        />
        <text className="fill-slate-700/90 text-[10px] font-semibold tracking-[0.15em] font-display">
          <textPath href="#iv-top-label-arc" startOffset="50%" textAnchor="middle">
            BIDIRECTIONAL SYNC
          </textPath>
        </text>

        <path
          d={BOTTOM_ARROW_ARC}
          fill="none"
          stroke="url(#iv-arrow-bot-grad)"
          strokeWidth="2.1"
          strokeLinecap="round"
          markerEnd="url(#iv-head-violet)"
          opacity="0.92"
        />
        <text className="fill-slate-700/90 text-[10px] font-semibold tracking-[0.15em] font-display">
          <textPath href="#iv-bot-label-arc" startOffset="50%" textAnchor="middle">
            REAL-TIME MIRRORING
          </textPath>
        </text>

        {/* 10. Concentric luminous frosted glass wells hugging the exact inner glass wall (r = 95.5) */}
        <circle
          cx={L.x}
          cy={L.y}
          r="95.5"
          fill="url(#iv-eye-gh)"
          stroke="rgba(255, 255, 255, 0.94)"
          strokeWidth="2"
        />
        <circle
          cx={L.x}
          cy={L.y}
          r="89"
          fill="none"
          stroke="rgba(255, 255, 255, 0.55)"
          strokeWidth="1"
        />
        <circle
          cx={R.x}
          cy={R.y}
          r="95.5"
          fill="url(#iv-eye-gl)"
          stroke="rgba(255, 255, 255, 0.94)"
          strokeWidth="2"
        />
        <circle
          cx={R.x}
          cy={R.y}
          r="89"
          fill="none"
          stroke="rgba(255, 255, 255, 0.55)"
          strokeWidth="1"
        />
      </svg>

      {/* Interactive HTML node labels locked precisely to the circle centers */}
      <button
        type="button"
        onClick={() => onSelectPlatform('github')}
        className="pointer-events-auto absolute -translate-x-1/2 -translate-y-1/2 flex flex-col items-center justify-center text-center group focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500 rounded-full cursor-pointer"
        style={{
          left: `${(L.x / 1000) * 100}%`,
          top: `${(L.y / 585) * 100}%`,
          width: '17.5%',
        }}
      >
        <div className="mb-1 transition-transform duration-200 group-hover:scale-110">
          <GitHubMark className="w-8 h-8 sm:w-10 sm:h-10 text-slate-900" />
        </div>
        <div className="font-display text-[9px] sm:text-[10.5px] font-extrabold tracking-[0.015em] text-slate-900 leading-tight whitespace-nowrap">
          GITHUB: <span className="tabular-nums">{gh.total}</span> REPOS
        </div>
        <div className="text-[8.5px] sm:text-[10px] text-slate-600 mt-0.5 tabular-nums whitespace-nowrap">
          {gh.public} Public · {gh.private} Private
        </div>
        <div className="text-[8.5px] sm:text-[10px] font-bold text-slate-800 mt-1 leading-tight tabular-nums whitespace-nowrap">
          Actions: <span className="text-indigo-700">{ghRuns.toLocaleString()} Runs</span>
        </div>
      </button>

      <button
        type="button"
        onClick={() => onSelectPlatform('gitlab')}
        className="pointer-events-auto absolute -translate-x-1/2 -translate-y-1/2 flex flex-col items-center justify-center text-center group focus:outline-none focus-visible:ring-2 focus-visible:ring-orange-500 rounded-full cursor-pointer"
        style={{
          left: `${(R.x / 1000) * 100}%`,
          top: `${(R.y / 585) * 100}%`,
          width: '17.5%',
        }}
      >
        <div className="mb-1 transition-transform duration-200 group-hover:scale-110">
          <GitLabMark className="w-8 h-8 sm:w-10 sm:h-10" />
        </div>
        <div className="font-display text-[9px] sm:text-[10.5px] font-extrabold tracking-[0.015em] text-slate-900 leading-tight whitespace-nowrap">
          GITLAB: <span className="tabular-nums">{gl.total}</span> REPOS
        </div>
        <div className="text-[8.5px] sm:text-[10px] text-slate-600 mt-0.5 tabular-nums whitespace-nowrap">
          {gl.public} Public · {gl.private} Private
        </div>
        <div className="text-[8.5px] sm:text-[10px] font-bold text-slate-800 mt-1 leading-tight tabular-nums whitespace-nowrap">
          CI/CD: <span className="text-orange-700">{glRuns.toLocaleString()} Jobs</span>
        </div>
      </button>
    </div>
  );
}
