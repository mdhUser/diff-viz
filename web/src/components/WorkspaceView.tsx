import { useEffect, useMemo, useRef, useState } from 'react';
import {
  ChevronDown,
  FolderGit2,
  GitBranch,
  History,
  Info,
  Loader2,
  NotebookText,
  RefreshCw,
  TriangleAlert,
} from 'lucide-react';
import type { ReviewData, ServiceEdge, WorkspaceMeta, WorkspaceRepo } from '../types';
import { apiFetch, describeResponseFailure, responseErrorDetail } from '../api';
import { cn } from '../cn';
import { useI18n } from '../i18n';
import { SettingsButton } from './SettingsButton';

const CARD_W = 280;
const CARD_H = 118;
const GAP_X = 220;
const GAP_Y = 42;
const PAD = 56;
const LANE_TOP = 32;
const LANE_GAP = 38;

function edgeColor(kind: string): string {
  if (kind === 'rpc' || kind === 'http') return '#6b7fd0';
  if (kind === 'mq') return '#c47a2c';
  if (kind === 'manifest') return '#8b9188';
  return '#b6a68e';
}

function edgeMarkerKind(kind: string): string {
  if (kind === 'http') return 'rpc';
  return kind === 'rpc' || kind === 'mq' || kind === 'manifest' ? kind : 'other';
}

interface WorkspaceVersion {
  reviewId: string;
  timestamp?: string;
  archived?: boolean;
  stats?: { repos?: number; changed?: number; impacted?: number };
  scopes?: Array<{ name?: string; mode?: string; label?: string }>;
}

interface WorkspaceViewProps {
  data: ReviewData;
  refreshing?: boolean;
  onOpenReview: (reviewId: string) => void;
  onOpenWorkspaceReview: (reviewId: string) => void;
  onRefresh: () => void;
}

function rankColumns(repos: WorkspaceRepo[], edges: ServiceEdge[]) {
  // A depends on B means A→B; the dependency should sit to the left so the
  // graph reads "what it depends on → what changes because of it".
  const rank = new Map(repos.map((repo) => [repo.id, 0]));
  for (let pass = 0; pass < repos.length; pass += 1) {
    let moved = false;
    for (const edge of edges) {
      if (!rank.has(edge.from) || !rank.has(edge.to)) continue;
      const next = Math.max(rank.get(edge.from) ?? 0, (rank.get(edge.to) ?? 0) + 1);
      if (next !== rank.get(edge.from)) {
        rank.set(edge.from, next);
        moved = true;
      }
    }
    if (!moved) break;
  }
  const columns = new Map<number, WorkspaceRepo[]>();
  for (const repo of repos) {
    const key = rank.get(repo.id) ?? 0;
    const list = columns.get(key) || [];
    list.push(repo);
    columns.set(key, list);
  }
  return columns;
}

export function WorkspaceView({
  data,
  refreshing,
  onOpenReview,
  onOpenWorkspaceReview,
  onRefresh,
}: WorkspaceViewProps) {
  const { t } = useI18n();
  const meta = data.meta as unknown as WorkspaceMeta;
  const repos = meta.repos ?? [];
  const edges = meta.serviceEdges ?? [];
  const summary = (meta.overallSummary || '').trim();
  const [summaryOpen, setSummaryOpen] = useState(true);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [historyLoading, setHistoryLoading] = useState(false);
  const [historyError, setHistoryError] = useState<string | null>(null);
  const [versions, setVersions] = useState<WorkspaceVersion[]>([]);

  const loadHistory = async (file: string) => {
    setHistoryLoading(true);
    setHistoryError(null);
    try {
      const response = await apiFetch(`/api/workspace/history?file=${encodeURIComponent(file)}`, {
        cache: 'no-store',
      });
      const payload = (await response.json().catch(() => ({}))) as {
        versions?: WorkspaceVersion[];
        error?: string;
      };
      if (!response.ok) {
        throw new Error(describeResponseFailure(response, payload.error || (await responseErrorDetail(response))));
      }
      setVersions(payload.versions ?? []);
    } catch (error) {
      setHistoryError(error instanceof Error ? error.message : String(error));
    } finally {
      setHistoryLoading(false);
    }
  };

  useEffect(() => {
    if (!meta.file) return;
    void loadHistory(meta.file);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [meta.file, data.meta.reviewId]);

  const canvasRef = useRef<HTMLDivElement>(null);
  const [viewportWidth, setViewportWidth] = useState(0);

  useEffect(() => {
    const element = canvasRef.current;
    if (!element) return;
    const update = () => setViewportWidth(element.clientWidth);
    update();
    const observer = new ResizeObserver(update);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  const layout = useMemo(() => {
    const columns = rankColumns(repos, edges);
    const rankOf = new Map<string, number>();
    for (const [rank, list] of columns) for (const repo of list) rankOf.set(repo.id, rank);
    const position = new Map<string, { x: number; y: number; repo: WorkspaceRepo }>();
    const maxRank = Math.max(0, ...[...columns.keys()]);
    const maxRows = Math.max(1, ...[...columns.values()].map((list) => list.length));
    const gapX = GAP_X;
    const cardW =
      viewportWidth > 0 && maxRank > 0
        ? Math.max(232, Math.min(CARD_W, (viewportWidth - PAD * 2 - GAP_X * maxRank) / (maxRank + 1)))
        : CARD_W;
    const longPairs = new Set<string>();
    for (const edge of edges) {
      const fromRank = rankOf.get(edge.from);
      const toRank = rankOf.get(edge.to);
      if (fromRank === undefined || toRank === undefined) continue;
      if (Math.abs(fromRank - toRank) > 1) longPairs.add(`${edge.from}->${edge.to}`);
    }
    const laneSpace = longPairs.size > 0 ? LANE_TOP + longPairs.size * LANE_GAP : 0;
    const cardsTop = PAD + laneSpace;
    const height = Math.max(cardsTop + PAD + maxRows * CARD_H + (maxRows - 1) * GAP_Y, 420);
    for (const [rank, list] of columns) {
      const columnHeight = list.length * CARD_H + (list.length - 1) * GAP_Y;
      const top = cardsTop + (height - cardsTop - PAD - columnHeight) / 2;
      list.forEach((repo, index) => {
        position.set(repo.id, {
          x: PAD + rank * (cardW + gapX),
          y: top + index * (CARD_H + GAP_Y),
          repo,
        });
      });
    }
    const width = PAD * 2 + (maxRank + 1) * cardW + maxRank * gapX;
    return { position, rankOf, width, height, gapX, cardW, laneCount: longPairs.size };
  }, [repos, edges, viewportWidth]);

  const edgeRoutes = useMemo(() => {
    const groups = new Map<string, ServiceEdge[]>();
    for (const edge of edges) {
      const key = `${edge.from}->${edge.to}`;
      const group = groups.get(key);
      if (group) group.push(edge);
      else groups.set(key, [edge]);
    }
    const routes: Array<{
      key: string;
      path: string;
      labelX: number;
      labelY: number;
      labelWidth: number;
      color: string;
      edges: ServiceEdge[];
    }> = [];
    let longIndex = 0;
    for (const [key, group] of groups) {
      const edge = group[0];
      const from = layout.position.get(edge.from);
      const to = layout.position.get(edge.to);
      if (!from || !to) continue;
      const fromRank = layout.rankOf.get(edge.from) ?? 0;
      const toRank = layout.rankOf.get(edge.to) ?? 0;
      const rightToLeft = fromRank > toRank;
      const color = edgeColor(edge.kind);
      if (Math.abs(fromRank - toRank) === 1) {
        const x1 = rightToLeft ? from.x : from.x + layout.cardW;
        const x2 = rightToLeft ? to.x + layout.cardW : to.x;
        const y1 = from.y + CARD_H / 2;
        const y2 = to.y + CARD_H / 2;
        const bend = Math.max(36, Math.abs(x1 - x2) * 0.45) * (rightToLeft ? -1 : 1);
        const path = `M ${x1} ${y1} C ${x1 + bend} ${y1}, ${x2 - bend} ${y2}, ${x2} ${y2}`;
        routes.push({
          key,
          path,
          labelX: (x1 + x2) / 2,
          labelY: (y1 + y2) / 2 - 22,
          labelWidth: Math.max(144, layout.gapX - 20),
          color,
          edges: group,
        });
      } else {
        const laneY = PAD + LANE_TOP + longIndex * LANE_GAP;
        longIndex += 1;
        const startX = from.x + layout.cardW / 2;
        const endX = to.x + layout.cardW / 2;
        const direction = endX >= startX ? 1 : -1;
        const path = [
          `M ${startX} ${from.y}`,
          `Q ${startX} ${laneY}, ${startX + direction * 26} ${laneY}`,
          `L ${endX - direction * 26} ${laneY}`,
          `Q ${endX} ${laneY}, ${endX} ${to.y}`,
        ].join(' ');
        routes.push({
          key,
          path,
          labelX: (startX + endX) / 2,
          labelY: laneY - 20,
          labelWidth: 260,
          color,
          edges: group,
        });
      }
    }
    return routes;
  }, [edges, layout]);

  return (
    <div className="app-bg flex h-screen flex-col overflow-hidden">
      <header className="flex shrink-0 items-center justify-between border-b border-line/80 px-6 py-3.5">
        <div className="min-w-0">
          <div className="flex items-center gap-2 text-[13px] font-semibold text-mist-100">
            <FolderGit2 size={14} className="text-accent" />
            {t('工作区 · {name}', { name: meta.name })}
          </div>
          <div className="mt-1 truncate font-mono text-[9.5px] text-mist-600">{meta.file}</div>
        </div>
        <div className="flex items-center gap-3 text-[10px] text-mist-500">
          <span>{t('{count} 个仓库', { count: meta.stats.repos })}</span>
          <span className="text-amber">{t('{count} 个有改动', { count: meta.stats.changed })}</span>
          <span className="text-accent">{t('{count} 个受影响', { count: meta.stats.impacted })}</span>
          <div className="relative">
            <button
              type="button"
              onClick={() => {
                setHistoryOpen((open) => !open);
                if (!historyOpen && meta.file) void loadHistory(meta.file);
              }}
              className={cn(
                'flex items-center gap-1 rounded-md border px-2 py-1 text-[10px] transition',
                historyOpen
                  ? 'border-accent/35 bg-accent-soft text-accent-bright'
                  : 'border-line bg-ink-850 text-mist-400 hover:border-accent/30 hover:text-mist-200',
              )}
              title={t('查看这个工作区的历史分析版本')}
            >
              <History size={11} />
              {t('历史')} {versions.length > 0 ? versions.length : ''}
              <ChevronDown size={9} />
            </button>
            {historyOpen ? (
              <div className="absolute right-0 top-[calc(100%+6px)] z-40 w-[340px] overflow-hidden rounded-xl border border-line bg-[#fffdf8] shadow-[0_18px_40px_-24px_rgba(60,50,30,0.45)]">
                <div className="flex items-center justify-between border-b border-line/70 px-3 py-2">
                  <span className="text-[10px] font-medium text-mist-200">{t('工作区历史版本')}</span>
                  <button
                    type="button"
                    onClick={() => meta.file && void loadHistory(meta.file)}
                    className="text-[9px] text-mist-600 transition hover:text-mist-200"
                  >
                    {t('刷新')}
                  </button>
                </div>
                <div className="max-h-[320px] overflow-y-auto p-1.5">
                  {historyLoading ? (
                    <div className="flex items-center gap-2 px-2 py-3 text-[10px] text-mist-600">
                      <Loader2 size={11} className="animate-spin text-accent" />
                      {t('正在读取历史…')}
                    </div>
                  ) : null}
                  {historyError ? (
                    <div className="px-2 py-3 text-[10px] leading-5 text-rose">
                      {t('读取历史失败：{error}', { error: historyError })}
                    </div>
                  ) : null}
                  {!historyLoading && !historyError && versions.length === 0 ? (
                    <div className="px-2 py-3 text-[10px] leading-5 text-mist-600">
                      {t('还没有历史版本。每次重新执行 `diff-viz workspace` 都会把上一版归档。')}
                    </div>
                  ) : null}
                  {versions.map((version) => {
                    const current = version.reviewId === meta.reviewId;
                    const changed = version.stats?.changed ?? 0;
                    const impacted = version.stats?.impacted ?? 0;
                    return (
                      <button
                        key={version.reviewId}
                        type="button"
                        onClick={() => {
                          setHistoryOpen(false);
                          if (!current) onOpenWorkspaceReview(version.reviewId);
                        }}
                        className={cn(
                          'mb-1 flex w-full flex-col gap-1 rounded-lg border px-2.5 py-2 text-left transition',
                          current
                            ? 'border-accent/30 bg-accent-soft'
                            : 'border-transparent hover:border-line hover:bg-ink-850/50',
                        )}
                      >
                        <span className="flex items-center gap-2">
                          <span className="font-mono text-[10px] text-mist-300">
                            {version.timestamp || t('未知时间')}
                          </span>
                          {version.archived ? (
                            <span className="rounded border border-line px-1 py-0.5 text-[8px] text-mist-600">{t('归档')}</span>
                          ) : (
                            <span className="rounded border border-mint/30 bg-mint/10 px-1 py-0.5 text-[8px] text-mint">
                              {t('最新')}
                            </span>
                          )}
                          {current ? <span className="ml-auto text-[8.5px] text-accent">{t('当前')}</span> : null}
                        </span>
                        <span className="flex flex-wrap items-center gap-x-2 text-[9px] text-mist-600">
                          <span>{t('{count} 仓库', { count: version.stats?.repos ?? 0 })}</span>
                          <span className="text-amber">{t('{count} 有改动', { count: changed })}</span>
                          <span className="text-accent">{t('{count} 受影响', { count: impacted })}</span>
                        </span>
                        {version.scopes?.length ? (
                          <span className="truncate font-mono text-[8px] text-mist-600">
                            {version.scopes.map((scope) => `${scope.name || ''}:${scope.mode || 'worktree'}`).join(' · ')}
                          </span>
                        ) : null}
                      </button>
                    );
                  })}
                </div>
              </div>
            ) : null}
          </div>
          <SettingsButton />
          <button
            type="button"
            onClick={onRefresh}
            className="flex items-center gap-1 rounded-md border border-line bg-ink-850 px-2 py-1 text-[10px] text-mist-400 transition hover:border-accent/30 hover:text-mist-200"
          >
            <RefreshCw size={11} className={refreshing ? 'animate-spin' : undefined} />
            {t('刷新')}
          </button>
        </div>
      </header>

      {summary ? (
        <section className="shrink-0 border-b border-line/80 bg-[#fffdf8] px-6 py-3">
          <button
            type="button"
            onClick={() => setSummaryOpen((open) => !open)}
            className="flex w-full items-center justify-between gap-3 text-left"
          >
            <span className="flex items-center gap-1.5 text-[11px] font-medium text-mist-200">
              <NotebookText size={12} className="text-accent" />
              {t('跨服务摘要')}
            </span>
            <span className="shrink-0 text-[9.5px] text-mist-600">{summaryOpen ? t('收起') : t('展开')}</span>
          </button>
          <p
            className={cn(
              'mt-2 whitespace-pre-line text-[11.5px] leading-[1.7] text-mist-400',
              summaryOpen ? '' : 'line-clamp-2',
            )}
          >
            {summary}
          </p>
        </section>
      ) : null}

      {meta.warnings && meta.warnings.length > 0 ? (
        <div className="flex shrink-0 items-start gap-2 border-b border-line/80 bg-[#fdf6ea] px-6 py-2 text-[10px] text-amber">
          <TriangleAlert size={12} className="mt-0.5 shrink-0" />
          <div className="space-y-0.5">
            {meta.warnings.map((warning) => (
              <div key={warning}>{warning}</div>
            ))}
          </div>
        </div>
      ) : null}

      {meta.notes && meta.notes.length > 0 ? (
        <div className="flex shrink-0 items-start gap-2 border-b border-line/80 bg-ink-850/50 px-6 py-2 text-[10px] text-mist-500">
          <Info size={12} className="mt-0.5 shrink-0" />
          <div className="space-y-0.5">
            {meta.notes.map((note) => (
              <div key={note}>{note}</div>
            ))}
          </div>
        </div>
      ) : null}

      <div ref={canvasRef} className="min-h-0 flex-1 overflow-auto">
        {repos.length === 0 ? (
          <div className="flex h-full items-center justify-center text-[11px] text-mist-500">
            {t('工作区里没有可用仓库')}
          </div>
        ) : (
          <div className="relative" style={{ width: layout.width, height: layout.height }}>
            <svg className="pointer-events-none absolute inset-0" width={layout.width} height={layout.height}>
              <defs>
                {['rpc', 'mq', 'manifest', 'other'].map((kind) => (
                  <marker
                    key={kind}
                    id={`workspace-edge-arrow-${kind}`}
                    viewBox="0 0 10 10"
                    refX="8"
                    refY="5"
                    markerWidth="6"
                    markerHeight="6"
                    orient="auto"
                  >
                    <path d="M 0 0 L 10 5 L 0 10 z" fill={edgeColor(kind)} />
                  </marker>
                ))}
              </defs>
              {edgeRoutes.map((route) => (
                <path
                  key={route.key}
                  d={route.path}
                  fill="none"
                  stroke={route.color}
                  strokeWidth={1.6}
                  strokeOpacity={0.8}
                  strokeLinecap="round"
                  markerEnd={`url(#workspace-edge-arrow-${edgeMarkerKind(route.edges[0].kind)})`}
                />
              ))}
            </svg>

            {edgeRoutes.map((route) => (
              <div
                key={`label-${route.key}`}
                className="absolute z-10 -translate-x-1/2 -translate-y-1/2"
                style={{ left: route.labelX, top: route.labelY, maxWidth: route.labelWidth }}
                title={route.edges.map((edge) => `${edge.kind}: ${edge.via || ''}`).join('\n')}
              >
                <div className="rounded-md border border-line/90 bg-[#fffdf8]/98 px-2 py-1 shadow-[0_3px_10px_-6px_rgba(60,50,30,0.45)]">
                  {route.edges.slice(0, 2).map((edge, index) => (
                    <div
                      key={`${route.key}-${index}`}
                      className={cn('flex items-start gap-1.5', index > 0 && 'mt-0.5')}
                    >
                      <span
                        className="mt-[1px] shrink-0 rounded px-1 py-[1px] text-[7.5px] font-medium uppercase tracking-wide"
                        style={{ color: edgeColor(edge.kind), backgroundColor: `${edgeColor(edge.kind)}1a` }}
                      >
                        {edge.kind}
                      </span>
                      <span
                        className="text-[9px] leading-[1.35] text-mist-500"
                        style={{
                          display: '-webkit-box',
                          WebkitLineClamp: 4,
                          WebkitBoxOrient: 'vertical',
                          overflow: 'hidden',
                        }}
                      >
                        {edge.via || edge.kind}
                      </span>
                    </div>
                  ))}
                  {route.edges.length > 2 ? (
                    <div className="mt-0.5 text-[8px] text-mist-600">+{route.edges.length - 2}</div>
                  ) : null}
                </div>
              </div>
            ))}

            {[...layout.position.values()].map(({ x, y, repo }) => {
              const impacted = !repo.changed && (repo.depth ?? 0) > 0;
              const stats = repo.stats || {};
              return (
                <button
                  key={repo.id}
                  type="button"
                  onClick={() => onOpenReview(repo.reviewId)}
                  style={{ left: x, top: y, width: layout.cardW, height: CARD_H }}
                  className={cn(
                    'absolute flex flex-col justify-between rounded-xl border bg-[#fffdf8] px-3.5 py-3 text-left transition hover:-translate-y-0.5 hover:shadow-[0_14px_30px_-22px_rgba(60,50,30,0.55)]',
                    repo.changed
                      ? 'border-amber/45 shadow-[0_10px_26px_-22px_rgba(214,160,62,0.9)]'
                      : impacted
                        ? 'border-dashed border-accent/45'
                        : 'border-line',
                  )}
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <div className="flex items-center gap-1.5">
                        <span
                          className={cn(
                            'h-2 w-2 shrink-0 rounded-full',
                            repo.changed ? 'bg-amber' : impacted ? 'bg-accent' : 'bg-mist-600',
                          )}
                        />
                        <span className="truncate text-[12px] font-medium text-mist-100" title={repo.name}>{repo.name}</span>
                      </div>
                      <div className="mt-1 flex items-center gap-1 font-mono text-[9px] text-mist-600">
                        <GitBranch size={9} />
                        <span className="truncate" title={repo.branch || undefined}>{repo.branch || '—'}</span>
                      </div>
                      {repo.scopeLabel && repo.scopeMode !== 'worktree' ? (
                        <div className="mt-0.5 truncate font-mono text-[8.5px] text-mist-600" title={repo.scopeLabel}>
                          {repo.scopeMode} · {repo.scopeLabel}
                        </div>
                      ) : null}
                    </div>
                    <span
                      className={cn(
                        'shrink-0 rounded px-1.5 py-0.5 text-[9px]',
                        repo.changed
                          ? 'bg-amber/15 text-amber'
                          : impacted
                            ? 'bg-accent/15 text-accent'
                            : 'bg-ink-800 text-mist-600',
                      )}
                    >
                      {repo.changed
                        ? t('有改动')
                        : impacted
                          ? t('受影响 · {depth}', { depth: repo.depth ?? 0 })
                          : t('未改动')}
                    </span>
                  </div>

                  <div className="flex items-end justify-between">
                    <div className="font-mono text-[10px] text-mist-500">
                      <span className="text-mint">+{stats.additions ?? 0}</span>
                      <span className="mx-1 text-mist-600">/</span>
                      <span className="text-rose">−{stats.deletions ?? 0}</span>
                      <span className="ml-2 text-mist-600">{t('{count} 文件', { count: stats.changedFiles ?? 0 })}</span>
                    </div>
                    <span className="text-[9px] text-mist-600">{t('打开 →')}</span>
                  </div>
                </button>
              );
            })}
          </div>
        )}
      </div>

      <footer className="flex shrink-0 items-center gap-4 border-t border-line/80 px-6 py-2 text-[9.5px] text-mist-600">
        <span className="flex items-center gap-1">
          <span className="h-2 w-2 rounded-full bg-amber" />
          {t('有改动')}
        </span>
        <span className="flex items-center gap-1">
          <span className="h-2 w-2 rounded-full bg-accent" />
          {t('受其他服务影响')}
        </span>
        <span className="flex items-center gap-1">
          <span className="h-2 w-2 rounded-full bg-mist-600" />
          {t('未改动')}
        </span>
        <span className="ml-auto">{t('箭头 = 依赖方向（左边被依赖），改动沿反方向传播')}</span>
      </footer>
    </div>
  );
}
