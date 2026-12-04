'use client';

import React, { useMemo, useState, useEffect } from 'react';
import { useLabFlow } from '@/context/LabFlowContext';
import { computeMemberWorkloadMap } from '@/utils/memberWorkload';
import {
  Presentation,
  Copy,
  Download,
  Flame,
  CheckCircle2,
  Clock,
  Users,
  Timer,
  Calendar,
  FileText,
} from 'lucide-react';
import { MemberAvatar } from '@/components/MemberAvatar';
import { generateMeetingMinutesMarkdown, formatDate, formatCountdownBadge } from '@/utils/date';
import { BLOCKER_CATEGORIES } from '@/data/mockData';

export const GroupMeetingView: React.FC = () => {
  const {
    tasks,
    projects,
    members,
    resources,
    directRequests,
    stages,
    filterMemberId,
    setFilterMemberId,
    setActiveBlockerTask,
    resolveBlocker,
    setSelectedTask,
    canEditTask,
    addToast,
    generateMyWeeklyDigest,
    language,
    t,
  } = useLabFlow();

  const [selectedMember, setSelectedMember] = useState<string>('all');
  const [meetingSeconds, setMeetingSeconds] = useState(0);
  const [isTimerRunning, setIsTimerRunning] = useState(true);
  const [minutesPreview, setMinutesPreview] = useState<string | null>(null);

  useEffect(() => {
    if (filterMemberId !== 'all') {
      setSelectedMember(filterMemberId);
    }
  }, [filterMemberId]);

  useEffect(() => {
    let timer: NodeJS.Timeout;
    if (isTimerRunning) {
      timer = setInterval(() => {
        setMeetingSeconds((prev) => prev + 1);
      }, 1000);
    }
    return () => clearInterval(timer);
  }, [isTimerRunning]);

  const formatTimer = (totalSec: number) => {
    const mins = Math.floor(totalSec / 60);
    const secs = totalSec % 60;
    return `${mins.toString().padStart(2, '0')}:${secs.toString().padStart(2, '0')}`;
  };

  const filteredTasks = selectedMember === 'all'
    ? tasks
    : tasks.filter((t) => t.leadAuthor.id === selectedMember);

  const completedTasks = filteredTasks.filter(
    (t) => t.stage === 'ACCEPTED' || !!t.completedAt
  );

  const activeTasks = filteredTasks.filter(
    (t) => !t.isBlocked && t.stage !== 'ACCEPTED' && !t.completedAt
  );

  const blockedTasks = filteredTasks.filter((t) => t.isBlocked);
  const workloadMap = useMemo(
    () => computeMemberWorkloadMap(members, projects, tasks, directRequests),
    [members, projects, tasks, directRequests]
  );

  const piMember = members.find((m) => m.role === 'PI') || members[0];
  const dynamicPiName = piMember
    ? (language === 'zh' ? piMember.nameZh : piMember.nameEn)
    : (language === 'zh' ? '教授 1' : 'Professor 1');

  const handleCopyWeeklyDigest = () => {
    const md = generateMyWeeklyDigest(selectedMember !== 'all' ? selectedMember : undefined);
    if (navigator.clipboard?.writeText) {
      navigator.clipboard
        .writeText(md)
        .then(() => {
          addToast(
            language === 'zh' ? '📋 个人周报已复制到剪贴板！' : '📋 Weekly Digest Copied!',
            language === 'zh' ? '已生成 Markdown 周进展汇报，可直接粘贴。' : 'Markdown weekly digest copied to clipboard.',
            'success'
          );
        })
        .catch(() => {
          setMinutesPreview(md);
        });
    } else {
      setMinutesPreview(md);
    }
  };

  const handleExportMinutes = () => {
    const md = generateMeetingMinutesMarkdown({
      labName: t.labTitle,
      piName: dynamicPiName,
      members,
      tasks,
      projects,
      resources,
      stages,
      selectedMemberId: selectedMember,
      lang: language,
    });

    navigator.clipboard
      .writeText(md)
      .then(() => {
        addToast(
          language === 'zh' ? '📋 组会纪要已复制到剪贴板！' : '📋 Meeting Minutes Copied!',
          language === 'zh' ? '已生成结构化 Markdown 纪要，可直接粘贴。' : 'Markdown minutes copied to clipboard.',
          'success'
        );
      })
      .catch(() => {
        setMinutesPreview(md);
      });
  };

  const handleDownloadMinutes = () => {
    const md = generateMeetingMinutesMarkdown({
      labName: t.labTitle,
      piName: dynamicPiName,
      members,
      tasks,
      projects,
      resources,
      stages,
      selectedMemberId: selectedMember,
      lang: language,
    });
    const blob = new Blob([md], { type: 'text/markdown' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `LabFlow_Meeting_Minutes_${new Date().toISOString().split('T')[0]}.md`;
    a.click();
    URL.revokeObjectURL(url);
    addToast(language === 'zh' ? '已下载纪要文档' : 'Minutes Downloaded', '', 'info');
  };

  return (
    <div className="flex-1 flex flex-col p-4 lg:p-6 max-w-[1720px] mx-auto w-full">
      {/* Top Standup Presenter Bar */}
      <div className="rounded-2xl bg-gradient-to-r from-white via-indigo-50/70 to-white dark:from-slate-900 dark:via-indigo-950/40 dark:to-slate-900 border border-slate-200 dark:border-slate-800 p-5 mb-6 shadow-sm dark:shadow-xl transition-colors">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
          {/* Left info */}
          <div className="flex items-center gap-3">
            <div className="p-3 rounded-xl bg-indigo-500/10 dark:bg-indigo-500/15 border border-indigo-500/30 text-indigo-600 dark:text-indigo-400">
              <Presentation className="w-6 h-6" />
            </div>
            <div>
              <div className="flex items-center gap-2">
                <span className="text-[10px] font-bold uppercase tracking-wider px-2 py-0.5 rounded bg-indigo-500/15 dark:bg-indigo-500/20 text-indigo-700 dark:text-indigo-300 border border-indigo-500/30">
                  {t.meeting}
                </span>
                <span className="text-xs text-slate-500 dark:text-slate-400 flex items-center gap-1">
                  <Calendar className="w-3.5 h-3.5 text-slate-400 dark:text-slate-500" />
                  {formatDate(new Date().toISOString(), language)}
                </span>
              </div>
              <h1 className="text-lg font-bold text-slate-900 dark:text-slate-100 mt-0.5">
                {t.standupTitle}
              </h1>
              <p className="text-xs text-slate-600 dark:text-slate-400">{t.standupDesc}</p>
            </div>
          </div>

          {/* Right actions */}
          <div className="flex items-center gap-3 shrink-0 flex-wrap">
            {/* Live Standup Timer */}
            <div className="flex items-center gap-2 px-3 py-1.5 rounded-xl bg-slate-100/90 dark:bg-slate-950/80 border border-slate-200 dark:border-slate-800 text-xs">
              <Timer className="w-4 h-4 text-indigo-600 dark:text-indigo-400 animate-spin-slow" />
              <div className="flex flex-col">
                <span className="text-[9px] uppercase font-semibold text-slate-500">
                  {t.timerLabel}
                </span>
                <span className="font-mono text-xs font-bold text-indigo-700 dark:text-indigo-300">
                  {formatTimer(meetingSeconds)}
                </span>
              </div>
              <button
                onClick={() => setIsTimerRunning(!isTimerRunning)}
                className="ml-1 text-[10px] text-slate-500 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white"
              >
                {isTimerRunning ? (language === 'zh' ? '暂停' : 'Pause') : (language === 'zh' ? '继续' : 'Resume')}
              </button>
            </div>

            {/* Personal Weekly Digest */}
            <button
              onClick={handleCopyWeeklyDigest}
              className="flex items-center gap-1.5 px-3 py-2 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 hover:border-indigo-500/50 text-slate-700 dark:text-slate-200 hover:text-slate-950 dark:hover:text-white font-medium text-xs transition-all shadow-sm"
              title={t.myWeeklyDigest}
            >
              <FileText className="w-3.5 h-3.5 text-indigo-600 dark:text-indigo-400" />
              <span>{t.myWeeklyDigest}</span>
            </button>

            {/* Export Markdown Minutes Button */}
            <button
              onClick={handleExportMinutes}
              className="flex items-center gap-2 px-4 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white font-semibold text-xs shadow-lg shadow-indigo-600/20 transition-all"
            >
              <Copy className="w-4 h-4" />
              <span>{t.exportMinutes}</span>
            </button>

            {/* Download .md */}
            <button
              onClick={handleDownloadMinutes}
              className="p-2 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 text-slate-500 dark:text-slate-400 hover:text-slate-800 dark:hover:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors"
              title={t.downloadMinutes}
            >
              <Download className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* Presenter Selector Pills */}
        <div className="mt-5 pt-4 border-t border-slate-200 dark:border-slate-800/80 flex items-center gap-2 overflow-x-auto pb-1 scrollbar-none">
          <span className="text-xs font-semibold text-slate-600 dark:text-slate-400 shrink-0 mr-1 flex items-center gap-1">
            <Users className="w-3.5 h-3.5" />
            {language === 'zh' ? '汇报人:' : 'Presenter:'}
          </span>

          <button
            onClick={() => {
              setSelectedMember('all');
              setFilterMemberId('all');
            }}
            className={`flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-medium border shrink-0 transition-all ${
              selectedMember === 'all'
                ? 'bg-indigo-500/15 dark:bg-indigo-500/20 text-indigo-700 dark:text-indigo-300 border-indigo-500/50 dark:border-indigo-500/60 font-bold shadow-sm'
                : 'bg-slate-50 dark:bg-slate-950/60 text-slate-600 dark:text-slate-400 border-slate-200 dark:border-slate-800 hover:border-slate-300 dark:hover:border-slate-700 hover:text-slate-900 dark:hover:text-slate-200'
            }`}
          >
            <span>{t.allMembers}</span>
            <span className="text-[10px] px-1.5 py-0.2 rounded-full bg-slate-200/80 dark:bg-slate-800 text-slate-600 dark:text-slate-400">
              {tasks.length}
            </span>
          </button>

          {members.map((m) => {
            const memberTaskCount = tasks.filter((t) => t.leadAuthor.id === m.id).length;
            const hasBlockers = tasks.some((t) => t.leadAuthor.id === m.id && t.isBlocked);
            const isSelected = selectedMember === m.id;
            const mName = language === 'zh' ? m.nameZh : m.nameEn;
            const load = workloadMap[m.id];

            return (
              <button
                key={m.id}
                onClick={() => {
                  setSelectedMember(m.id);
                  setFilterMemberId(m.id);
                }}
                title={
                  load
                    ? language === 'zh'
                      ? `${load.projectCount} 个课题 · ${load.taskCount} 个活跃任务 · ${load.blockedCount} 卡点 · ${load.openRequestsToMeCount} 待审请求`
                      : `${load.projectCount} projects · ${load.taskCount} active · ${load.blockedCount} blocked · ${load.openRequestsToMeCount} open requests`
                    : undefined
                }
                className={`flex items-center gap-2 px-3 py-1.5 rounded-xl text-xs font-medium border shrink-0 transition-all ${
                  isSelected
                    ? 'bg-indigo-500/15 dark:bg-indigo-600/20 text-indigo-700 dark:text-indigo-300 border-indigo-500/50 dark:border-indigo-500/60 font-bold shadow-sm'
                    : 'bg-slate-50 dark:bg-slate-950/60 text-slate-600 dark:text-slate-400 border-slate-200 dark:border-slate-800 hover:border-slate-300 dark:hover:border-slate-700 hover:text-slate-900 dark:hover:text-slate-200'
                }`}
              >
                <MemberAvatar member={m} size="xs" />
                <span>{mName}</span>
                <span className="text-[10px] text-slate-500 dark:text-slate-400">[{m.role}]</span>
                {hasBlockers && (
                  <span className="h-2 w-2 rounded-full bg-rose-500 animate-pulse" />
                )}
                <span className="text-[10px] px-1.5 py-0.2 rounded-full bg-slate-200/80 dark:bg-slate-800 text-slate-600 dark:text-slate-300">
                  {memberTaskCount} · {load?.projectCount ?? 0}P
                </span>
                {load && load.openRequestsToMeCount > 0 && (
                  <span className="text-[10px] px-1.5 py-0.2 rounded-full bg-amber-500/15 text-amber-700 dark:text-amber-300 font-semibold">
                    {load.openRequestsToMeCount}R
                  </span>
                )}
              </button>
            );
          })}
        </div>
      </div>

      {/* 3-Column Executive Summary Layout */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6 flex-1 items-start pb-8">
        {/* Column 1: Completed Recently */}
        <div className="flex flex-col rounded-2xl bg-slate-100/80 dark:bg-slate-950/70 border border-slate-200 dark:border-slate-800/90 p-4 shadow-sm transition-colors">
          <div className="flex items-center justify-between pb-3 border-b border-slate-200 dark:border-slate-800 mb-3">
            <div className="flex items-center gap-2">
              <div className="p-1.5 rounded-lg bg-emerald-500/15 border border-emerald-500/30 text-emerald-600 dark:text-emerald-400">
                <CheckCircle2 className="w-4 h-4" />
              </div>
              <div>
                <h2 className="text-xs font-bold text-slate-800 dark:text-slate-200 uppercase tracking-wider">
                  {t.colCompleted}
                </h2>
                <span className="text-[11px] text-emerald-600 dark:text-emerald-400 font-medium">
                  {t.colCompletedSub}
                </span>
              </div>
            </div>
            <span className="px-2 py-0.5 rounded-full text-xs font-bold bg-emerald-500/10 text-emerald-700 dark:text-emerald-400 border border-emerald-500/30">
              {completedTasks.length}
            </span>
          </div>

          <div className="space-y-3">
            {completedTasks.map((t) => (
              <div
                key={t.id}
                onClick={() => setSelectedTask(t)}
                className="cursor-pointer p-3.5 rounded-xl bg-white dark:bg-slate-900/80 border border-slate-200 dark:border-slate-800 hover:border-emerald-500/50 shadow-sm transition-all space-y-2 group"
              >
                <div className="flex items-center justify-between">
                  <span className="text-[10px] font-bold px-2 py-0.5 rounded bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border border-emerald-500/30">
                    {t.projectTag}
                  </span>
                  <span className="text-[11px] text-slate-500 dark:text-slate-400 font-mono">
                    {formatDate(t.completedAt || t.deadline, language)}
                  </span>
                </div>
                <h3 className="text-xs font-semibold text-slate-800 dark:text-slate-100 group-hover:text-emerald-600 dark:group-hover:text-emerald-300 transition-colors leading-snug">
                  {t.title}
                </h3>
                <div className="flex items-center justify-between text-[11px] text-slate-500 dark:text-slate-400 pt-1 border-t border-slate-200/80 dark:border-slate-800/60">
                  <span>{language === 'zh' ? t.leadAuthor.nameZh : t.leadAuthor.nameEn}</span>
                  <span className="text-emerald-600 dark:text-emerald-400 font-mono">{t.progress || 100}%</span>
                </div>
              </div>
            ))}

            {completedTasks.length === 0 && (
              <div className="p-8 text-center text-slate-400 dark:text-slate-500 text-xs border border-dashed border-slate-300 dark:border-slate-800 rounded-xl">
                {language === 'zh' ? '暂无归档成果' : 'No archived items'}
              </div>
            )}
          </div>
        </div>

        {/* Column 2: Active & In Progress */}
        <div className="flex flex-col rounded-2xl bg-slate-100/80 dark:bg-slate-950/70 border border-slate-200 dark:border-slate-800/90 p-4 shadow-sm transition-colors">
          <div className="flex items-center justify-between pb-3 border-b border-slate-200 dark:border-slate-800 mb-3">
            <div className="flex items-center gap-2">
              <div className="p-1.5 rounded-lg bg-indigo-500/15 border border-indigo-500/30 text-indigo-600 dark:text-indigo-400">
                <Clock className="w-4 h-4" />
              </div>
              <div>
                <h2 className="text-xs font-bold text-slate-800 dark:text-slate-200 uppercase tracking-wider">
                  {t.colActive}
                </h2>
                <span className="text-[11px] text-indigo-600 dark:text-indigo-400 font-medium">
                  {t.colActiveSub}
                </span>
              </div>
            </div>
            <span className="px-2 py-0.5 rounded-full text-xs font-bold bg-indigo-500/10 text-indigo-700 dark:text-indigo-400 border border-indigo-500/30">
              {activeTasks.length}
            </span>
          </div>

          <div className="space-y-3">
            {activeTasks.map((t) => {
              const ddl = formatCountdownBadge(t.deadline, language);
              return (
                <div
                  key={t.id}
                  onClick={() => setSelectedTask(t)}
                  className="cursor-pointer p-3.5 rounded-xl bg-white dark:bg-slate-900/80 border border-slate-200 dark:border-slate-800 hover:border-indigo-500/50 shadow-sm transition-all space-y-2 group"
                >
                  <div className="flex items-center justify-between">
                    <span className="text-[10px] font-bold px-2 py-0.5 rounded bg-indigo-500/15 text-indigo-700 dark:text-indigo-300 border border-indigo-500/30">
                      {t.projectTag}
                    </span>
                    <span className={`text-[10px] px-2 py-0.5 rounded-full border ${ddl.className}`}>
                      {ddl.text}
                    </span>
                  </div>
                  <h3 className="text-xs font-semibold text-slate-800 dark:text-slate-100 group-hover:text-indigo-600 dark:group-hover:text-indigo-300 transition-colors leading-snug">
                    {t.title}
                  </h3>
                  <div className="flex items-center justify-between text-[11px] text-slate-500 dark:text-slate-400 pt-1 border-t border-slate-200/80 dark:border-slate-800/60">
                    <span>{language === 'zh' ? t.leadAuthor.nameZh : t.leadAuthor.nameEn}</span>
                    <span className="text-indigo-600 dark:text-indigo-400 font-mono">{t.progress || 0}%</span>
                  </div>
                </div>
              );
            })}

            {activeTasks.length === 0 && (
              <div className="p-8 text-center text-slate-400 dark:text-slate-500 text-xs border border-dashed border-slate-300 dark:border-slate-800 rounded-xl">
                {language === 'zh' ? '暂无进行中课题' : 'No active tasks'}
              </div>
            )}
          </div>
        </div>

        {/* Column 3: Critical Blockers Requiring PI Decision */}
        <div className="flex flex-col rounded-2xl bg-red-50/70 dark:bg-red-950/20 border-2 border-red-400/60 dark:border-red-500/50 p-4 shadow-sm dark:shadow-xl dark:shadow-red-950/20 transition-colors">
          <div className="flex items-center justify-between pb-3 border-b border-red-200 dark:border-red-500/30 mb-3">
            <div className="flex items-center gap-2">
              <div className="p-1.5 rounded-lg bg-red-500/15 dark:bg-red-500/20 border border-red-400/40 dark:border-red-500/40 text-red-600 dark:text-red-400">
                <Flame className="w-4 h-4 animate-pulse" />
              </div>
              <div>
                <h2 className="text-xs font-bold text-red-900 dark:text-red-200 uppercase tracking-wider">
                  {t.colBlockers}
                </h2>
                <span className="text-[11px] text-red-700 dark:text-red-300 font-medium">
                  {t.colBlockersSub}
                </span>
              </div>
            </div>
            <span className="px-2 py-0.5 rounded-full text-xs font-bold bg-red-500/15 dark:bg-red-500/20 text-red-700 dark:text-red-300 border border-red-400/40 dark:border-red-500/40 animate-pulse">
              {blockedTasks.length}
            </span>
          </div>

          <div className="space-y-3">
            {blockedTasks.map((t) => {
              const catMeta = t.blocker
                ? BLOCKER_CATEGORIES[t.blocker.category] || BLOCKER_CATEGORIES.OTHER
                : null;
              const catLabel = language === 'zh' ? catMeta?.labelZh : catMeta?.labelEn;

              return (
                <div
                  key={t.id}
                  className="p-4 rounded-xl bg-white dark:bg-slate-900 border border-red-300 dark:border-red-500/50 space-y-2.5 shadow-sm dark:shadow-md"
                >
                  <div className="flex items-center justify-between">
                    <span className="text-[10px] font-bold px-2 py-0.5 rounded bg-red-500/10 dark:bg-red-500/20 text-red-700 dark:text-red-300 border border-red-400/40 dark:border-red-500/40">
                      {t.projectTag}
                    </span>
                    <span className="text-[10px] font-bold px-2 py-0.5 rounded uppercase bg-red-500/10 dark:bg-red-500/20 text-red-700 dark:text-red-300 border border-red-400/40 dark:border-red-500/40">
                      {catLabel || (language === 'zh' ? '卡点' : 'Blocker')}
                    </span>
                  </div>

                  <h3
                    onClick={() => setSelectedTask(t)}
                    className="text-xs font-bold text-slate-900 dark:text-slate-100 hover:text-red-600 dark:hover:text-red-300 cursor-pointer transition-colors leading-snug"
                  >
                    {t.title}
                  </h3>

                  {/* Where stuck */}
                  <div className="p-2.5 rounded-lg bg-red-50 dark:bg-red-950/40 border border-red-200 dark:border-red-500/30 text-xs">
                    <p className="text-slate-700 dark:text-slate-200 leading-relaxed text-[11px]">
                      {t.blocker?.details}
                    </p>
                  </div>

                  {/* Decision Needed from PI & Quick Unblock button */}
                  <div className="pt-1 flex items-center justify-between gap-2">
                    <div className="text-[11px] text-slate-600 dark:text-slate-300">
                      <span className="text-slate-500">{language === 'zh' ? '决断对象: ' : 'Escalated to: '}</span>
                      <span className="font-bold text-indigo-700 dark:text-indigo-300">
                        {t.blocker?.escalatedTo || (language === 'zh' ? t.pi.nameZh : t.pi.nameEn)}
                      </span>
                    </div>

                    {canEditTask(t) && (
                      <div className="flex items-center gap-1.5">
                        <button
                          onClick={() => setActiveBlockerTask(t)}
                          className="px-2.5 py-1 rounded-lg bg-slate-100 hover:bg-slate-200 dark:bg-slate-800 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-200 text-[11px] font-medium transition-colors"
                        >
                          {language === 'zh' ? '编辑' : 'Edit'}
                        </button>
                        <button
                          onClick={() => resolveBlocker(t.id)}
                          className="flex items-center gap-1 px-3 py-1 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-[11px] font-bold shadow transition-colors"
                        >
                          <CheckCircle2 className="w-3 h-3" />
                          <span>{language === 'zh' ? '解除' : 'Resolve'}</span>
                        </button>
                      </div>
                    )}
                  </div>
                </div>
              );
            })}

            {blockedTasks.length === 0 && (
              <div className="p-8 text-center text-emerald-700 dark:text-emerald-400 text-xs border border-dashed border-emerald-400/50 dark:border-emerald-500/30 rounded-xl bg-emerald-50/70 dark:bg-emerald-950/10">
                🎉 {t.noBlockers}
              </div>
            )}
          </div>
        </div>
      </div>

      {/* Minutes Preview Modal if clipboard fallback */}
      {minutesPreview && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/50 dark:bg-slate-950/80 backdrop-blur-sm">
          <div className="relative w-full max-w-3xl rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-6 text-slate-900 dark:text-slate-100 max-h-[85vh] flex flex-col shadow-xl">
            <h3 className="text-sm font-bold text-slate-900 dark:text-slate-100 mb-2">
              {language === 'zh' ? '会议纪要文档预览' : 'Meeting Minutes Markdown Preview'}
            </h3>
            <textarea
              readOnly
              value={minutesPreview}
              rows={15}
              className="w-full bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded-xl p-3 text-xs font-mono text-slate-800 dark:text-slate-300 leading-relaxed mb-4 flex-1"
            />
            <div className="flex justify-end gap-2">
              <button
                onClick={() => setMinutesPreview(null)}
                className="px-4 py-2 rounded-xl bg-slate-100 hover:bg-slate-200 dark:bg-slate-800 dark:hover:bg-slate-700 text-xs text-slate-700 dark:text-slate-200 font-medium transition-colors"
              >
                {t.cancel}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
