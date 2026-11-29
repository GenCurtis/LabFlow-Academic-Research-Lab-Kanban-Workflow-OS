'use client';

import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useLabFlow } from '@/context/LabFlowContext';
import type { LabMember, ProjectItem, TaskItem, ViewMode } from '@/types';
import { ALL_VIEW_MODES, VIEW_META } from '@/utils/viewPreferences';
import {
  ArrowRight,
  BookOpen,
  Command,
  FolderKanban,
  ListTodo,
  Search,
  Settings,
  User,
} from 'lucide-react';

type CommandKind = 'view' | 'task' | 'project' | 'member' | 'literature' | 'settings';

interface PaletteCommand {
  id: string;
  kind: CommandKind;
  title: string;
  subtitle?: string;
  keywords: string;
  run: () => void;
  icon: React.ReactNode;
}

export const CommandPalette: React.FC = () => {
  const {
    tasks,
    projects,
    members,
    literatureItems,
    setViewMode,
    setSelectedTask,
    setSelectedProjectFilter,
    setFilterMemberId,
    setIsSettingsOpen,
    setActiveSettingsTab,
    language,
  } = useLabFlow();
  const isZh = language === 'zh';
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [activeIndex, setActiveIndex] = useState(0);
  const inputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    const openPalette = () => {
      setOpen(true);
      setQuery('');
      setActiveIndex(0);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k') {
        event.preventDefault();
        setOpen((prev) => !prev);
        setQuery('');
        setActiveIndex(0);
      }
      if (event.key === 'Escape') setOpen(false);
    };
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('labflow:command-palette', openPalette);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('labflow:command-palette', openPalette);
    };
  }, []);

  useEffect(() => {
    if (open) {
      window.setTimeout(() => inputRef.current?.focus(), 0);
    }
  }, [open]);

  const commands = useMemo<PaletteCommand[]>(() => {
    const close = () => setOpen(false);
    const viewCommands = ALL_VIEW_MODES.map((mode: ViewMode) => {
      const meta = VIEW_META[mode];
      return {
        id: `view-${mode}`,
        kind: 'view' as const,
        title: isZh ? meta.labelZh : meta.labelEn,
        subtitle: isZh ? meta.descZh : meta.descEn,
        keywords: `${mode} ${meta.labelEn} ${meta.labelZh} ${meta.descEn} ${meta.descZh}`,
        run: () => {
          setViewMode(mode);
          close();
        },
        icon: <ArrowRight className="w-3.5 h-3.5" />,
      };
    });

    const taskCommands: PaletteCommand[] = tasks.slice(0, 80).map((task: TaskItem) => ({
      id: `task-${task.id}`,
      kind: 'task',
      title: task.title,
      subtitle: `${task.projectTag || task.projectId} · ${task.stage}`,
      keywords: `${task.title} ${task.projectTag} ${task.projectId} ${task.stage} ${task.leadAuthor?.nameEn || ''}`,
      run: () => {
        setViewMode('kanban');
        setSelectedTask(task);
        close();
      },
      icon: <ListTodo className="w-3.5 h-3.5" />,
    }));

    const projectCommands: PaletteCommand[] = projects.map((project: ProjectItem) => ({
      id: `project-${project.id}`,
      kind: 'project',
      title: project.title,
      subtitle: project.tag || project.targetVenue,
      keywords: `${project.title} ${project.tag} ${project.targetVenue} ${project.category || ''}`,
      run: () => {
        setViewMode('kanban');
        setSelectedProjectFilter(project.id);
        close();
      },
      icon: <FolderKanban className="w-3.5 h-3.5" />,
    }));

    const memberCommands: PaletteCommand[] = members.map((member: LabMember) => ({
      id: `member-${member.id}`,
      kind: 'member',
      title: isZh ? member.nameZh : member.nameEn,
      subtitle: `${member.role} · ${member.accessRole}`,
      keywords: `${member.nameZh} ${member.nameEn} ${member.email} ${member.role} ${member.accessRole}`,
      run: () => {
        setViewMode('kanban');
        setFilterMemberId(member.id);
        close();
      },
      icon: <User className="w-3.5 h-3.5" />,
    }));

    const literatureCommands: PaletteCommand[] = (literatureItems || []).slice(0, 80).map((item) => ({
      id: `literature-${item.id}`,
      kind: 'literature' as const,
      title: item.title,
      subtitle: [item.authors, item.year, item.venue].filter(Boolean).join(' · '),
      keywords: `${item.title} ${item.authors} ${item.venue || ''} ${item.doi || ''} ${item.tags.join(' ')}`,
      run: () => {
        setActiveSettingsTab('literature');
        setIsSettingsOpen(true);
        close();
      },
      icon: <BookOpen className="w-3.5 h-3.5" />,
    }));

    const settingsCommand: PaletteCommand = {
      id: 'settings',
      kind: 'settings',
      title: isZh ? '打开设置中心' : 'Open Settings',
      subtitle: isZh ? '成员、资源、文献、审计、备份' : 'Members, resources, literature, audit, backup',
      keywords: 'settings 设置 preferences 成员 资源 文献',
      run: () => {
        setIsSettingsOpen(true);
        close();
      },
      icon: <Settings className="w-3.5 h-3.5" />,
    };

    return [
      ...viewCommands,
      settingsCommand,
      ...taskCommands,
      ...projectCommands,
      ...memberCommands,
      ...literatureCommands,
    ];
  }, [
    tasks,
    projects,
    members,
    literatureItems,
    isZh,
    setViewMode,
    setSelectedTask,
    setSelectedProjectFilter,
    setFilterMemberId,
    setIsSettingsOpen,
    setActiveSettingsTab,
  ]);

  const filtered = useMemo(() => {
    const needle = query.trim().toLowerCase();
    if (!needle) return commands.slice(0, 24);
    return commands
      .filter((command) => command.keywords.toLowerCase().includes(needle))
      .slice(0, 24);
  }, [commands, query]);

  useEffect(() => {
    setActiveIndex((prev) => Math.min(prev, Math.max(filtered.length - 1, 0)));
  }, [filtered.length]);

  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-[90] flex items-start justify-center pt-[12vh] px-3 bg-slate-950/50 dark:bg-slate-950/70 backdrop-blur-sm"
      onClick={() => setOpen(false)}
    >
      <div
        className="w-full max-w-xl rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-2xl overflow-hidden"
        onClick={(event) => event.stopPropagation()}
      >
        <div className="flex items-center gap-2 px-4 py-3 border-b border-slate-200 dark:border-slate-800">
          <Search className="w-4 h-4 text-slate-400" />
          <input
            ref={inputRef}
            value={query}
            onChange={(event) => {
              setQuery(event.target.value);
              setActiveIndex(0);
            }}
            onKeyDown={(event) => {
              if (event.key === 'ArrowDown') {
                event.preventDefault();
                setActiveIndex((prev) => Math.min(prev + 1, filtered.length - 1));
              } else if (event.key === 'ArrowUp') {
                event.preventDefault();
                setActiveIndex((prev) => Math.max(prev - 1, 0));
              } else if (event.key === 'Enter') {
                event.preventDefault();
                filtered[activeIndex]?.run();
              }
            }}
            placeholder={
              isZh
                ? '搜索任务、项目、成员、文献或视图…'
                : 'Search tasks, projects, members, literature, views…'
            }
            className="flex-1 bg-transparent border-none outline-none text-sm text-slate-800 dark:text-slate-100 placeholder:text-slate-400"
          />
          <span className="hidden sm:flex items-center gap-1 text-[10px] text-slate-400">
            <Command className="w-3 h-3" />K
          </span>
        </div>

        <div className="max-h-[55vh] overflow-y-auto p-1.5">
          {filtered.length === 0 && (
            <div className="p-6 text-center text-xs text-slate-500">
              {isZh ? '没有匹配结果' : 'No matching commands'}
            </div>
          )}
          {filtered.map((command, index) => (
            <button
              key={command.id}
              type="button"
              onMouseEnter={() => setActiveIndex(index)}
              onClick={command.run}
              className={`w-full flex items-center gap-2.5 px-3 py-2 rounded-xl text-left transition-colors ${
                index === activeIndex
                  ? 'bg-indigo-500/10 text-indigo-800 dark:text-indigo-200'
                  : 'text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800'
              }`}
            >
              <span className="text-slate-400">{command.icon}</span>
              <span className="min-w-0 flex-1">
                <span className="block truncate text-xs font-semibold">{command.title}</span>
                {command.subtitle && (
                  <span className="block truncate text-[10px] text-slate-400">
                    {command.subtitle}
                  </span>
                )}
              </span>
              <span className="text-[9px] uppercase tracking-wider text-slate-400">
                {command.kind}
              </span>
            </button>
          ))}
        </div>
      </div>
    </div>
  );
};
