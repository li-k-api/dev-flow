import type { GitGraphCommit } from '@/types';

export const GRAPH_ROW_HEIGHT = 48;
export const GRAPH_LANE_WIDTH = 14;
export const GRAPH_PADDING_X = 10;

export const LANE_COLORS = [
  'var(--ui-primary)',
  'var(--ui-ok)',
  '#a855f7',
  'var(--ui-warn)',
  '#06b6d4',
  '#ec4899',
  '#f97316',
  '#14b8a6',
] as const;

export interface GraphEdge {
  fromCol: number;
  toCol: number;
  colorIndex: number;
  kind: 'straight' | 'merge-in' | 'branch-out';
}

export interface GraphLaneLine {
  col: number;
  colorIndex: number;
}

export interface CommitGraphRow {
  commit: GitGraphCommit;
  col: number;
  colorIndex: number;
  isHead: boolean;
  isMerge: boolean;
  passThroughLanes: GraphLaneLine[];
  incomingEdges: GraphEdge[];
  outgoingEdges: GraphEdge[];
  continuingLanes: GraphLaneLine[];
}

export interface GitGraphLayout {
  rows: CommitGraphRow[];
  maxLanes: number;
}

export function getLaneX(col: number): number {
  return GRAPH_PADDING_X + col * GRAPH_LANE_WIDTH + GRAPH_LANE_WIDTH / 2;
}

export function getGraphWidth(maxLanes: number): number {
  return Math.max(1, maxLanes) * GRAPH_LANE_WIDTH + GRAPH_PADDING_X * 2;
}

export function getLaneColor(colorIndex: number): string {
  const len = LANE_COLORS.length;
  return LANE_COLORS[((colorIndex % len) + len) % len];
}

export function buildCurvePath(x1: number, y1: number, x2: number, y2: number): string {
  if (x1 === x2) {
    return `M ${x1} ${y1} L ${x2} ${y2}`;
  }
  const midY = (y1 + y2) / 2;
  return `M ${x1} ${y1} C ${x1} ${midY}, ${x2} ${midY}, ${x2} ${y2}`;
}

function findFreeLane(lanes: (string | null)[]): number {
  const idx = lanes.indexOf(null);
  return idx !== -1 ? idx : lanes.length;
}

function trimTrailingNulls(lanes: (string | null)[], colors: number[]): void {
  while (lanes.length > 0 && lanes[lanes.length - 1] === null) {
    lanes.pop();
    colors.pop();
  }
}

/**
 * Computes deterministic SVG lane coordinates for a topologically ordered commit list.
 */
export function computeGraphLanes(commits: GitGraphCommit[]): GitGraphLayout {
  if (commits.length === 0) {
    return { rows: [], maxLanes: 0 };
  }

  const activeLanes: (string | null)[] = [];
  const laneColors: number[] = [];
  let nextColorIndex = 0;
  let maxLanes = 1;

  const rows: CommitGraphRow[] = commits.map((commit) => {
    const beforeLanes = activeLanes.slice();
    const beforeColors = laneColors.slice();

    const matchingCols: number[] = [];
    for (let i = 0; i < beforeLanes.length; i += 1) {
      if (beforeLanes[i] === commit.sha) {
        matchingCols.push(i);
      }
    }

    let col: number;
    let colorIndex: number;

    if (matchingCols.length > 0) {
      col = matchingCols[0];
      colorIndex = beforeColors[col] ?? 0;
    } else {
      col = findFreeLane(activeLanes);
      colorIndex = nextColorIndex;
      nextColorIndex += 1;
      activeLanes[col] = commit.sha;
      laneColors[col] = colorIndex;
    }

    const incomingEdges: GraphEdge[] = [];
    for (const matchCol of matchingCols) {
      const matchColor = beforeColors[matchCol] ?? colorIndex;
      incomingEdges.push({
        fromCol: matchCol,
        toCol: col,
        colorIndex: matchColor,
        kind: matchCol === col ? 'straight' : 'merge-in',
      });
      if (matchCol !== col) {
        activeLanes[matchCol] = null;
      }
    }

    const passThroughLanes: GraphLaneLine[] = [];
    for (let i = 0; i < beforeLanes.length; i += 1) {
      if (beforeLanes[i] !== null && beforeLanes[i] !== commit.sha) {
        passThroughLanes.push({
          col: i,
          colorIndex: beforeColors[i] ?? 0,
        });
      }
    }

    const parents = commit.parents || [];
    const outgoingEdges: GraphEdge[] = [];

    if (parents.length === 0) {
      activeLanes[col] = null;
    } else {
      const firstParent = parents[0];
      activeLanes[col] = firstParent;
      laneColors[col] = colorIndex;
      outgoingEdges.push({
        fromCol: col,
        toCol: col,
        colorIndex,
        kind: 'straight',
      });

      const handledParents = new Set<string>([firstParent]);
      for (let pIdx = 1; pIdx < parents.length; pIdx += 1) {
        const parentSha = parents[pIdx];
        if (!parentSha || handledParents.has(parentSha)) continue;
        handledParents.add(parentSha);

        const existingCol = activeLanes.indexOf(parentSha);
        if (existingCol !== -1) {
          const targetColor = laneColors[existingCol] ?? colorIndex;
          outgoingEdges.push({
            fromCol: col,
            toCol: existingCol,
            colorIndex: targetColor,
            kind: 'branch-out',
          });
        } else {
          const branchCol = findFreeLane(activeLanes);
          const branchColor = nextColorIndex;
          nextColorIndex += 1;
          activeLanes[branchCol] = parentSha;
          laneColors[branchCol] = branchColor;
          outgoingEdges.push({
            fromCol: col,
            toCol: branchCol,
            colorIndex: branchColor,
            kind: 'branch-out',
          });
        }
      }
    }

    const continuingLanes: GraphLaneLine[] = [];
    for (let i = 0; i < activeLanes.length; i += 1) {
      if (activeLanes[i] !== null) {
        continuingLanes.push({
          col: i,
          colorIndex: laneColors[i] ?? 0,
        });
      }
    }

    maxLanes = Math.max(
      maxLanes,
      col + 1,
      ...passThroughLanes.map((l) => l.col + 1),
      ...continuingLanes.map((l) => l.col + 1),
    );

    trimTrailingNulls(activeLanes, laneColors);

    const isHead = (commit.refs || []).some((r) => r.type === 'head' || r.isHead);
    const isMerge = parents.length > 1;

    return {
      commit,
      col,
      colorIndex,
      isHead,
      isMerge,
      passThroughLanes,
      incomingEdges,
      outgoingEdges,
      continuingLanes,
    };
  });

  return { rows, maxLanes };
}
