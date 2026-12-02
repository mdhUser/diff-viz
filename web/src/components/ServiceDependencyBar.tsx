import { ArrowRight, Waypoints } from 'lucide-react';
import type { ServiceEdge, WorkspaceRepo } from '../types';
import { useI18n } from '../i18n';
import { cn } from '../cn';

interface ServiceDependencyBarProps {
  repo?: string;
  repos: WorkspaceRepo[];
  edges: ServiceEdge[];
  onOpenService: (reviewId: string) => void;
}

const KIND_STYLE: Record<string, string> = {
  rpc: 'border-[#c9d4ef] bg-[#eef2fb] text-[#4a5f9e]',
  mq: 'border-[#ecd4b3] bg-[#fbf3e4] text-[#9a631b]',
  manifest: 'border-[#d9d6c8] bg-[#f3f1e8] text-[#6d7169]',
};

function ServiceName({
  name,
  repo,
  repos,
  onOpenService,
}: {
  name: string;
  repo: string;
  repos: WorkspaceRepo[];
  onOpenService: (reviewId: string) => void;
}) {
  const target = repos.find((entry) => entry.id === name);
  const isCurrent = name === repo;
  const canOpen = !isCurrent && Boolean(target?.reviewId);
  if (canOpen) {
    return (
      <button
        type="button"
        onClick={() => onOpenService(target!.reviewId!)}
        className="rounded px-0.5 font-medium text-[#2f4f8f] underline decoration-[#9ab0d6] decoration-dotted underline-offset-2 transition hover:text-[#1f3a70]"
        title={target?.branch ? `${name} · ${target.branch}` : name}
      >
        {name}
      </button>
    );
  }
  return (
    <span className={cn('px-0.5', isCurrent ? 'font-semibold text-[#3d4a4f]' : 'text-[#3d4a4f]')}>
      {name}
    </span>
  );
}

/**
 * Compact service-to-service edge strip shown when a repository was opened
 * from a workspace overview. The file graph cannot show RPC/MQ links between
 * repos, so this strip surfaces the workspace-level relationships without
 * replacing the code graph.
 */
export function ServiceDependencyBar({ repo, repos, edges, onOpenService }: ServiceDependencyBarProps) {
  const { t } = useI18n();
  if (!repo) return null;
  const outgoing = edges.filter((edge) => edge.from === repo);
  const incoming = edges.filter((edge) => edge.to === repo);
  if (outgoing.length === 0 && incoming.length === 0) return null;

  return (
    <div className="flex h-9 shrink-0 items-center gap-2 overflow-x-auto border-b border-line/70 bg-[#f5f0e4] px-3.5">
      <span className="flex shrink-0 items-center gap-1.5 rounded-md border border-[#d8cfb9] bg-[#fffdf8] px-2 py-1 text-[10px] font-semibold text-[#6d624d]">
        <Waypoints size={11} className="text-[#8a6a2f]" />
        {t('服务依赖')}
      </span>
      {outgoing.map((edge) => (
        <span
          key={`out:${edge.id ?? `${edge.from}->${edge.to}`}`}
          className="flex shrink-0 items-center gap-1.5 rounded-md border border-[#ded5c2] bg-[#fffdf8] px-2 py-1 text-[10px] text-[#6b6252]"
          title={edge.via ?? `${edge.from} → ${edge.to}`}
        >
          <span className="text-[#8b9188]">{t('本服务')}</span>
          <ArrowRight size={10} className="text-[#a39a86]" />
          <ServiceName name={edge.to} repo={repo} repos={repos} onOpenService={onOpenService} />
          <span className={cn('rounded border px-1 py-px font-mono text-[8.5px] uppercase', KIND_STYLE[edge.kind] ?? KIND_STYLE.manifest)}>
            {edge.kind}
          </span>
          {edge.via ? (
            <span className="max-w-[260px] truncate text-[9px] text-[#8b806b]">{edge.via}</span>
          ) : null}
        </span>
      ))}
      {incoming.map((edge) => (
        <span
          key={`in:${edge.id ?? `${edge.from}->${edge.to}`}`}
          className="flex shrink-0 items-center gap-1.5 rounded-md border border-[#ded5c2] bg-[#fffdf8] px-2 py-1 text-[10px] text-[#6b6252]"
          title={edge.via ?? `${edge.from} → ${edge.to}`}
        >
          <ServiceName name={edge.from} repo={repo} repos={repos} onOpenService={onOpenService} />
          <ArrowRight size={10} className="text-[#a39a86]" />
          <span className="text-[#8b9188]">{t('本服务')}</span>
          <span className={cn('rounded border px-1 py-px font-mono text-[8.5px] uppercase', KIND_STYLE[edge.kind] ?? KIND_STYLE.manifest)}>
            {edge.kind}
          </span>
          {edge.via ? (
            <span className="max-w-[260px] truncate text-[9px] text-[#8b806b]">{edge.via}</span>
          ) : null}
        </span>
      ))}
    </div>
  );
}
