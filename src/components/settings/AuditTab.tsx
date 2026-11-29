'use client';

import React, { useEffect, useState } from 'react';
import { useLabFlow } from '@/context/LabFlowContext';
import type { AuditEvent } from '@/types';
import { History, RefreshCw, ShieldCheck } from 'lucide-react';

function entityLabel(type: AuditEvent['entityType'], zh: boolean): string {
  const labels: Record<AuditEvent['entityType'], [string, string]> = {
    task: ['任务', 'Task'],
    project: ['项目', 'Project'],
    member: ['成员', 'Member'],
    stage: ['阶段', 'Stage'],
    venue: ['Venue', 'Venue'],
    resource: ['资源', 'Resource'],
    resourceMovement: ['资源事件', 'Resource event'],
    literatureItem: ['文献', 'Literature'],
    weeklyTodo: ['周待办', 'Weekly todo'],
    directRequest: ['1-on-1 请求', 'Direct request'],
    checklistTemplate: ['清单模板', 'Checklist template'],
    workspace: ['工作区', 'Workspace'],
  };
  return labels[type]?.[zh ? 0 : 1] || type;
}

export const AuditTab: React.FC = () => {
  const { language, addToast } = useLabFlow();
  const isZh = language === 'zh';
  const [events, setEvents] = useState<AuditEvent[]>([]);
  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState('');

  const load = async () => {
    setIsLoading(true);
    setError('');
    try {
      const res = await fetch('/api/audit?limit=200', { cache: 'no-store' });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const body = (await res.json()) as { events?: AuditEvent[] };
      setEvents(Array.isArray(body.events) ? body.events : []);
    } catch {
      setError(isZh ? '无法加载审计日志（需要管理员权限）' : 'Could not load audit log (admin required)');
    } finally {
      setIsLoading(false);
    }
  };

  useEffect(() => {
    void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return (
    <div className="space-y-4">
      <div className="flex items-start justify-between gap-3">
        <div>
          <h3 className="text-sm font-bold flex items-center gap-2">
            <History className="w-4 h-4 text-indigo-500" />
            {isZh ? '审计日志' : 'Audit Log'}
          </h3>
          <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-1">
            {isZh
              ? '服务端追加写入的任务/项目/成员/设置变更记录；不包含 PIN 哈希。'
              : 'Append-only server-side changes for tasks, projects, members and settings; PIN hashes are excluded.'}
          </p>
        </div>
        <button
          type="button"
          onClick={() => {
            void load();
            addToast(isZh ? '已刷新审计日志' : 'Audit log refreshed', '', 'info');
          }}
          disabled={isLoading}
          className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 disabled:opacity-50"
        >
          <RefreshCw className={`w-3.5 h-3.5 ${isLoading ? 'animate-spin' : ''}`} />
          {isZh ? '刷新' : 'Refresh'}
        </button>
      </div>

      {error && (
        <div className="p-3 rounded-xl border border-rose-500/30 bg-rose-500/10 text-xs text-rose-700 dark:text-rose-300">
          {error}
        </div>
      )}

      {!error && events.length === 0 && (
        <div className="p-8 text-center rounded-xl border border-dashed border-slate-300 dark:border-slate-700 text-xs text-slate-500">
          <ShieldCheck className="w-8 h-8 mx-auto mb-2 opacity-40" />
          {isZh ? '暂无审计事件。保存一次工作区后会出现。' : 'No audit events yet. Save the workspace once.'}
        </div>
      )}

      <div className="space-y-2">
        {events.map((event) => (
          <div
            key={event.id}
            className="p-3 rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/60 dark:bg-slate-950/40"
          >
            <div className="flex flex-wrap items-center gap-2 text-[11px]">
              <span className="px-2 py-0.5 rounded-full bg-indigo-500/10 text-indigo-700 dark:text-indigo-300 font-semibold">
                {entityLabel(event.entityType, isZh)}
              </span>
              <span className="text-slate-500">{event.actorName}</span>
              <span className="text-slate-400">·</span>
              <span className="text-slate-500">
                {new Date(event.at).toLocaleString(isZh ? 'zh-CN' : 'en-US')}
              </span>
              <span className="text-slate-400">·</span>
              <span className="text-slate-500">rev {event.revision}</span>
            </div>
            <div className="mt-1 text-xs text-slate-700 dark:text-slate-300">
              {event.summary}
            </div>
            {event.entityIds.length > 0 && (
              <div className="mt-1 text-[10px] text-slate-400 break-all">
                {event.entityIds.join(', ')}
              </div>
            )}
          </div>
        ))}
      </div>
    </div>
  );
};
