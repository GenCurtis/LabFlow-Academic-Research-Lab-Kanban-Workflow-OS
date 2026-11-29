'use client';

import React, { useEffect, useRef, useState } from 'react';
import { useLabFlow } from '@/context/LabFlowContext';
import type { ViewMode, WorkspaceScope } from '@/types';
import { VIEW_META } from '@/utils/viewPreferences';
import { Bookmark, Check, Plus, Trash2 } from 'lucide-react';

const STORAGE_KEY = 'labflow_saved_views_v1';

function storageKeyFor(userId: string): string {
  return `${STORAGE_KEY}:${userId || 'anonymous'}`;
}

interface SavedView {
  id: string;
  name: string;
  createdAt: string;
  viewMode: ViewMode;
  workspaceScope: WorkspaceScope;
  searchQuery: string;
  filterMemberId: string;
  filterOnlyBlockers: boolean;
  selectedStageFilter: string;
  selectedProjectFilter: string;
  selectedWorkshopFilter: string;
}

function readSavedViews(userId: string): SavedView[] {
  try {
    const raw = localStorage.getItem(storageKeyFor(userId));
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((view): view is SavedView => {
      if (!view || typeof view !== 'object') return false;
      if (typeof view.id !== 'string' || typeof view.name !== 'string') return false;
      if (
        typeof view.viewMode !== 'string' ||
        !Object.prototype.hasOwnProperty.call(VIEW_META, view.viewMode)
      ) {
        return false;
      }
      const stringFields = [
        'searchQuery',
        'filterMemberId',
        'selectedStageFilter',
        'selectedProjectFilter',
        'selectedWorkshopFilter',
      ];
      if (stringFields.some((field) => typeof view[field] !== 'string')) return false;
      if (typeof view.filterOnlyBlockers !== 'boolean') return false;
      return view.workspaceScope === 'MINE' || view.workspaceScope === 'PUBLIC_LAB';
    });
  } catch {
    return [];
  }
}

function writeSavedViews(userId: string, views: SavedView[]) {
  try {
    localStorage.setItem(storageKeyFor(userId), JSON.stringify(views.slice(-30)));
  } catch {}
}

export const SavedViewsMenu: React.FC = () => {
  const {
    currentUserId,
    viewMode,
    setViewMode,
    workspaceScope,
    setWorkspaceScope,
    searchQuery,
    setSearchQuery,
    filterMemberId,
    setFilterMemberId,
    filterOnlyBlockers,
    setFilterOnlyBlockers,
    selectedStageFilter,
    setSelectedStageFilter,
    selectedProjectFilter,
    setSelectedProjectFilter,
    selectedWorkshopFilter,
    setSelectedWorkshopFilter,
    language,
  } = useLabFlow();
  const isZh = language === 'zh';
  const [open, setOpen] = useState(false);
  const [views, setViews] = useState<SavedView[]>([]);
  const [name, setName] = useState('');
  const containerRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    setViews(readSavedViews(currentUserId));
  }, [currentUserId]);

  useEffect(() => {
    if (!open) return;
    const onMouseDown = (event: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(event.target as Node)) {
        setOpen(false);
      }
    };
    document.addEventListener('mousedown', onMouseDown);
    return () => document.removeEventListener('mousedown', onMouseDown);
  }, [open]);

  const save = () => {
    const cleanName = name.trim();
    if (!cleanName) return;
    const next: SavedView[] = [
      ...views,
      {
        id: `view-${Date.now()}`,
        name: cleanName,
        createdAt: new Date().toISOString(),
        viewMode,
        workspaceScope,
        searchQuery,
        filterMemberId,
        filterOnlyBlockers,
        selectedStageFilter,
        selectedProjectFilter,
        selectedWorkshopFilter,
      },
    ].slice(-30);
    setViews(next);
    writeSavedViews(currentUserId, next);
    setName('');
  };

  const apply = (view: SavedView) => {
    setViewMode(view.viewMode);
    setWorkspaceScope(view.workspaceScope);
    setSearchQuery(view.searchQuery);
    setFilterMemberId(view.filterMemberId);
    setFilterOnlyBlockers(view.filterOnlyBlockers);
    setSelectedStageFilter(view.selectedStageFilter);
    setSelectedProjectFilter(view.selectedProjectFilter);
    setSelectedWorkshopFilter(view.selectedWorkshopFilter);
    setOpen(false);
  };

  const remove = (id: string) => {
    const next = views.filter((view) => view.id !== id);
    setViews(next);
    writeSavedViews(currentUserId, next);
  };

  return (
    <div className="relative" ref={containerRef}>
      <button
        type="button"
        onClick={() => setOpen((prev) => !prev)}
        className="p-1.5 rounded-lg bg-slate-100 dark:bg-slate-900 border border-slate-200 dark:border-slate-800 text-slate-700 dark:text-slate-300 hover:text-indigo-600 dark:hover:text-indigo-400 transition-colors shadow-sm"
        title={isZh ? '保存的视图' : 'Saved views'}
      >
        <Bookmark className="w-4 h-4" />
      </button>
      {open && (
        <div className="absolute right-0 top-full mt-2 w-72 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-2xl z-50 p-2.5">
          <div className="text-[10px] font-bold uppercase tracking-wider text-slate-400 px-1 mb-1.5">
            {isZh ? '保存当前视图' : 'Save current view'}
          </div>
          <div className="flex items-center gap-1.5 mb-2">
            <input
              value={name}
              onChange={(event) => setName(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === 'Enter') save();
              }}
              placeholder={isZh ? '例如：本周投稿冲刺' : 'e.g. Submission sprint'}
              className="min-w-0 flex-1 bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded-lg px-2 py-1.5 text-[11px] focus:outline-none focus:border-indigo-500"
            />
            <button
              type="button"
              onClick={save}
              disabled={!name.trim()}
              className="p-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-500 disabled:opacity-50 text-white"
              title={isZh ? '保存' : 'Save'}
            >
              <Plus className="w-3.5 h-3.5" />
            </button>
          </div>
          <div className="space-y-1 max-h-64 overflow-y-auto">
            {views.length === 0 && (
              <div className="px-1 py-3 text-[11px] text-slate-500 text-center">
                {isZh ? '还没有保存的视图。' : 'No saved views yet.'}
              </div>
            )}
            {views
              .slice()
              .reverse()
              .map((view) => (
                <div
                  key={view.id}
                  className="flex items-center gap-1 rounded-lg px-1.5 py-1 hover:bg-slate-50 dark:hover:bg-slate-800"
                >
                  <button
                    type="button"
                    onClick={() => apply(view)}
                    className="min-w-0 flex-1 text-left"
                  >
                    <span className="block truncate text-[11px] font-semibold text-slate-700 dark:text-slate-200">
                      {view.name}
                    </span>
                    <span className="block truncate text-[10px] text-slate-400">
                      {isZh ? VIEW_META[view.viewMode].labelZh : VIEW_META[view.viewMode].labelEn}
                      {' · '}
                      {view.workspaceScope === 'MINE' ? (isZh ? '仅看我的' : 'Mine') : isZh ? '组内公开' : 'Lab'}
                    </span>
                  </button>
                  <button
                    type="button"
                    onClick={() => apply(view)}
                    className="p-1 rounded text-slate-400 hover:text-emerald-600"
                    title={isZh ? '应用' : 'Apply'}
                  >
                    <Check className="w-3 h-3" />
                  </button>
                  <button
                    type="button"
                    onClick={() => remove(view.id)}
                    className="p-1 rounded text-slate-400 hover:text-rose-600"
                    title={isZh ? '删除' : 'Delete'}
                  >
                    <Trash2 className="w-3 h-3" />
                  </button>
                </div>
              ))}
          </div>
          <p className="text-[9px] text-slate-400 px-1 mt-2">
            {isZh ? '保存在本浏览器；后续可升级为成员偏好同步。' : 'Stored in this browser; member-preference sync is a later step.'}
          </p>
        </div>
      )}
    </div>
  );
};
