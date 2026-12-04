'use client';

import React, { useState, useEffect } from 'react';
import { useLabFlow } from '@/context/LabFlowContext';
import { AcademicStage, AssetLinks, Priority, VisibilityLevel, WorkCategory } from '@/types';
import { BLOCKER_CATEGORIES } from '@/data/mockData';
import {
  WORK_CATEGORIES,
  WORK_CATEGORY_META,
  resolveTaskWorkCategory,
} from '@/utils/workCategory';
import {
  X,
  Flame,
  CheckCircle2,
  Trash2,
  Save,
  Lock,
  GitBranch,
  ListPlus,
  ListChecks,
  ExternalLink,
} from 'lucide-react';
import { ProjectHandoffSummary } from '@/components/ProjectHandoffSummary';
import { TaskLogicTreeEditor } from '@/components/TaskLogicTreeEditor';
import { TaskChecklistTemplateBar } from '@/components/TaskChecklistTemplateBar';
import { AssetLinksEditor } from '@/components/AssetLinksEditor';
import { normalizeExternalUrl, resolveVenueUrl } from '@/utils/venues';

export const TaskDetailDrawer: React.FC = () => {
  const {
    selectedTask,
    setSelectedTask,
    setLogicTreeTaskId,
    pushChecklistItemToWeeklyTodo,
    currentUserId,
    viewMode,
    moveTask,
    updateTask,
    deleteTask,
    members,
    projects,
    venues,
    stages,
    language,
    t,
    resolveBlocker,
    addToast,
    canEditTask,
    canDeleteTask,
  } = useLabFlow();

  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [workCategory, setWorkCategory] = useState<WorkCategory>('PAPER');
  const [partnerOrg, setPartnerOrg] = useState('');
  const [milestoneNode, setMilestoneNode] = useState('');
  const [stage, setStage] = useState<AcademicStage>('DATA_EXP');
  const [priority, setPriority] = useState<Priority>('MEDIUM');
  const [visibility, setVisibility] = useState<VisibilityLevel>('PUBLIC');
  const [startDate, setStartDate] = useState('');
  const [deadline, setDeadline] = useState('');
  const [progress, setProgress] = useState(0);
  const [targetVenue, setTargetVenue] = useState('');
  const [targetVenueUrl, setTargetVenueUrl] = useState('');
  const [projectTag, setProjectTag] = useState('');
  const [leadAuthorId, setLeadAuthorId] = useState('');
  const [piId, setPiId] = useState('');
  const [assets, setAssets] = useState<AssetLinks>({});
  const [checklist, setChecklist] = useState<{ id: string; text: string; done: boolean }[]>([]);
  const [newSubtaskText, setNewSubtaskText] = useState('');
  const [drawerTab, setDrawerTab] = useState<'basic' | 'logicTree'>('basic');

  useEffect(() => {
    if (selectedTask) {
      setTitle(selectedTask.title);
      setDescription(selectedTask.description || '');
      setWorkCategory(resolveTaskWorkCategory(selectedTask, projects));
      setPartnerOrg(selectedTask.partnerOrg || '');
      setMilestoneNode(selectedTask.milestoneNode || '');
      setStage(selectedTask.stage);
      setPriority(selectedTask.priority);
      setVisibility(selectedTask.visibility || 'PUBLIC');
      setStartDate(selectedTask.startDate || '');
      setDeadline(selectedTask.deadline ? selectedTask.deadline.split('T')[0] : '');
      setProgress(selectedTask.progress || 0);
      setTargetVenue(selectedTask.targetVenue);
      setTargetVenueUrl(selectedTask.targetVenueUrl || '');
      setProjectTag(selectedTask.projectTag);
      setLeadAuthorId(selectedTask.leadAuthor?.id || members[0]?.id || '');
      setPiId(selectedTask.pi?.id || members[0]?.id || '');
      setAssets(selectedTask.assets || {});
      setChecklist(selectedTask.checklist || []);
    }
  }, [selectedTask, members, projects]);

  if (!selectedTask || viewMode === 'kanban') return null;

  const editable = canEditTask(selectedTask);
  const deletable = canDeleteTask(selectedTask);

  const handleSave = (e: React.FormEvent) => {
    e.preventDefault();
    if (!editable) {
      addToast(t.readOnlyNotice, '', 'warning');
      return;
    }

    const lead = members.find((m) => m.id === leadAuthorId) || selectedTask.leadAuthor;
    const pi = members.find((m) => m.id === piId) || selectedTask.pi;

    updateTask(selectedTask.id, {
      title,
      description,
      workCategory,
      partnerOrg: partnerOrg.trim() || undefined,
      milestoneNode: milestoneNode.trim() || undefined,
      stage,
      priority,
      visibility,
      startDate: startDate || undefined,
      deadline,
      progress,
      targetVenue,
      targetVenueUrl: normalizeExternalUrl(targetVenueUrl),
      projectTag,
      leadAuthor: lead,
      pi,
      assets,
      checklist,
    });
    if (stage !== selectedTask.stage) {
      moveTask(selectedTask.id, stage);
    }
    setSelectedTask(null);
  };

  const handleDelete = () => {
    if (!deletable) {
      addToast(t.cannotDeleteNotice, '', 'error');
      return;
    }
    if (confirm(t.confirmDelete)) {
      deleteTask(selectedTask.id);
    }
  };

  const handleAddSubtask = () => {
    if (!editable || !newSubtaskText.trim()) return;
    const newId = `sub-${Date.now()}`;
    setChecklist([...checklist, { id: newId, text: newSubtaskText.trim(), done: false }]);
    setNewSubtaskText('');
  };

  const handleToggleSubtask = (subId: string) => {
    if (!editable) return;
    setChecklist(checklist.map((c) => (c.id === subId ? { ...c, done: !c.done } : c)));
  };

  const handleDeleteSubtask = (subId: string) => {
    if (!editable) return;
    setChecklist(checklist.filter((c) => c.id !== subId));
  };

  const inputClass =
    'w-full bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded-xl px-3 py-2 text-xs text-slate-900 dark:text-slate-200 focus:outline-none focus:border-indigo-500/60 disabled:opacity-70';

  const linkedProject = projects.find((p) => p.id === selectedTask.projectId);

  return (
    <div className="fixed inset-0 z-50 flex justify-end bg-slate-950/60 backdrop-blur-sm animate-in fade-in duration-200">
      <div className="w-full max-w-2xl h-full bg-white dark:bg-slate-900 border-l border-slate-200 dark:border-slate-800 shadow-2xl flex flex-col overflow-hidden animate-in slide-in-from-right duration-200">
        {/* Drawer Header */}
        <div className="p-4 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between gap-3 bg-slate-50 dark:bg-slate-950/60">
          <div className="flex items-center gap-2">
            <span className="text-xs font-bold px-2 py-0.5 rounded bg-indigo-500/15 dark:bg-indigo-500/20 text-indigo-700 dark:text-indigo-300 border border-indigo-500/30">
              {projectTag || 'Project'}
            </span>
            <span className="text-xs text-slate-500 dark:text-slate-400">{t.inspector}</span>
            {!editable && (
              <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-semibold bg-amber-500/15 text-amber-700 dark:text-amber-300 border border-amber-500/30">
                <Lock className="w-3 h-3" />
                {language === 'zh' ? '只读观察' : 'Read-Only'}
              </span>
            )}
          </div>

          <div className="flex items-center gap-2">
            {deletable && (
              <button
                type="button"
                onClick={handleDelete}
                className="p-1.5 rounded-lg text-slate-500 hover:text-rose-500 hover:bg-slate-200/70 dark:hover:bg-slate-800 transition-colors"
                title={t.delete}
              >
                <Trash2 className="w-4 h-4" />
              </button>
            )}
            <button
              type="button"
              onClick={() => setSelectedTask(null)}
              className="p-1.5 rounded-lg text-slate-500 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200 hover:bg-slate-200/70 dark:hover:bg-slate-800 transition-colors"
            >
              <X className="w-5 h-5" />
            </button>
          </div>
        </div>

        {/* Drawer Mode Switcher */}
        <div className="px-4 py-2 border-b border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 flex items-center gap-2">
          <button
            type="button"
            onClick={() => setDrawerTab('basic')}
            className={`px-3 py-1.5 rounded-lg text-xs font-semibold flex items-center gap-1.5 transition-colors ${
              drawerTab === 'basic'
                ? 'bg-indigo-600 text-white shadow-sm'
                : 'text-slate-600 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800'
            }`}
          >
            <ListChecks className="w-3.5 h-3.5" />
            <span>{t.basicAndChecklistTab}</span>
          </button>
          <button
            type="button"
            onClick={() => setDrawerTab('logicTree')}
            className={`px-3 py-1.5 rounded-lg text-xs font-semibold flex items-center gap-1.5 transition-colors ${
              drawerTab === 'logicTree'
                ? 'bg-indigo-600 text-white shadow-sm'
                : 'text-slate-600 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800'
            }`}
          >
            <GitBranch className="w-3.5 h-3.5" />
            <span>{t.logicTreeTab}</span>
          </button>
        </div>

        {/* Drawer Body */}
        {drawerTab === 'logicTree' ? (
          <div className="flex-1 overflow-y-auto p-5">
            <TaskLogicTreeEditor
              task={selectedTask}
              editable={editable}
              compact={true}
              onExpandFullscreen={() => setLogicTreeTaskId(selectedTask.id)}
            />
          </div>
        ) : (
        <form onSubmit={handleSave} className="flex-1 overflow-y-auto p-5 space-y-4">
          {selectedTask.isBlocked && selectedTask.blocker && (
            <div className="p-4 rounded-xl bg-red-50 dark:bg-red-950/30 border border-red-300 dark:border-red-500/40 space-y-2.5">
              <div className="flex items-center justify-between">
                <span className="text-xs font-bold text-red-600 dark:text-red-400 flex items-center gap-1.5 uppercase">
                  <Flame className="w-4 h-4 text-red-500" />
                  {t.activeBlockerAlert}
                </span>
                {editable && (
                  <button
                    type="button"
                    onClick={() => resolveBlocker(selectedTask.id)}
                    className="flex items-center gap-1 px-2.5 py-1 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-[11px] font-bold shadow"
                  >
                    <CheckCircle2 className="w-3.5 h-3.5" />
                    <span>{t.resolveAction}</span>
                  </button>
                )}
              </div>

              <div className="text-xs text-slate-800 dark:text-slate-200 bg-white/80 dark:bg-slate-900/80 p-3 rounded-lg border border-red-200 dark:border-slate-800 space-y-1">
                <div>
                  <span className="text-slate-500 dark:text-slate-400 font-semibold">
                    {t.blockerCategory}:{' '}
                  </span>
                  <span className="text-red-600 dark:text-red-300 font-medium">
                    {language === 'zh'
                      ? BLOCKER_CATEGORIES[selectedTask.blocker.category]?.labelZh
                      : BLOCKER_CATEGORIES[selectedTask.blocker.category]?.labelEn}
                  </span>
                </div>
                <div>
                  <span className="text-slate-500 dark:text-slate-400 font-semibold">
                    {t.whereStuck}:{' '}
                  </span>
                  <span>{selectedTask.blocker.details}</span>
                </div>
              </div>
            </div>
          )}

          <div>
            <label className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1">
              {t.paperTitle} *
            </label>
            <input
              type="text"
              required
              disabled={!editable}
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              className="w-full bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded-xl px-3 py-2 text-sm text-slate-900 dark:text-slate-100 font-semibold focus:outline-none focus:border-indigo-500/60 disabled:opacity-70"
            />
          </div>

          {linkedProject &&
            (linkedProject.researchQuestion ||
              linkedProject.sharedDataset ||
              (linkedProject.handoffHistory && linkedProject.handoffHistory.length > 0) ||
              (linkedProject.inheritedFrom && linkedProject.inheritedFrom.length > 0)) && (
              <div className="p-3 rounded-xl bg-slate-50 dark:bg-slate-950/70 border border-slate-200 dark:border-slate-800 space-y-1.5">
                <div className="text-[10px] font-bold uppercase tracking-wider text-slate-400">
                  {language === 'zh'
                    ? `所属课题脉络 · ${linkedProject.tag}`
                    : `Project Context · ${linkedProject.tag}`}
                </div>
                <ProjectHandoffSummary
                  project={linkedProject}
                  language={language}
                  members={members}
                  allProjects={projects}
                  compact={false}
                />
              </div>
            )}

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <div>
              <label className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1">
                {language === 'zh' ? '业务归属分类' : 'Work Category'}
              </label>
              <select
                disabled={!editable}
                value={workCategory}
                onChange={(e) => setWorkCategory(e.target.value as WorkCategory)}
                className={inputClass}
              >
                {WORK_CATEGORIES.map((cat) => (
                  <option key={cat} value={cat}>
                    {language === 'zh'
                      ? WORK_CATEGORY_META[cat].labelZh
                      : WORK_CATEGORY_META[cat].labelEn}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1">
                {language === 'zh' ? '资助方 / 合作企业' : 'Partner / Sponsor'}
              </label>
              <input
                type="text"
                disabled={!editable}
                value={partnerOrg}
                onChange={(e) => setPartnerOrg(e.target.value)}
                placeholder={language === 'zh' ? '可选' : 'Optional'}
                className={inputClass}
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1">
                {language === 'zh' ? '关键时间节点要求' : 'Milestone / Node'}
              </label>
              <input
                type="text"
                disabled={!editable}
                value={milestoneNode}
                onChange={(e) => setMilestoneNode(e.target.value)}
                placeholder={language === 'zh' ? '可选' : 'Optional'}
                className={inputClass}
              />
            </div>
          </div>

          <div className="grid grid-cols-3 gap-3">
            <div>
              <label className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1">
                {t.academicStage} *
              </label>
              <select
                disabled={!editable}
                value={stage}
                onChange={(e) => setStage(e.target.value as AcademicStage)}
                className={inputClass}
              >
                {stages.map((s) => (
                  <option key={s.id} value={s.id} className="bg-white dark:bg-slate-900">
                    {language === 'zh' ? s.labelZh : s.labelEn}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1">
                {t.priority}
              </label>
              <select
                disabled={!editable}
                value={priority}
                onChange={(e) => setPriority(e.target.value as Priority)}
                className={inputClass}
              >
                <option value="LOW">Low</option>
                <option value="MEDIUM">Medium</option>
                <option value="HIGH">High</option>
                <option value="URGENT">Urgent 🔥</option>
              </select>
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1">
                {t.visibility}
              </label>
              <select
                disabled={!editable}
                value={visibility}
                onChange={(e) => setVisibility(e.target.value as VisibilityLevel)}
                className={inputClass}
              >
                <option value="PUBLIC">{t.visibilityPublic}</option>
                <option value="TEAM_ONLY">{t.visibilityTeamOnly}</option>
                <option value="PI_ONLY">{t.visibilityPIOnly}</option>
              </select>
            </div>
          </div>

          <div className="grid grid-cols-3 gap-3">
            <div>
              <label className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1">
                {t.startDate}
              </label>
              <input
                type="date"
                disabled={!editable}
                value={startDate}
                onChange={(e) => setStartDate(e.target.value)}
                className={inputClass}
              />
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1">
                {t.endDate}
              </label>
              <input
                type="date"
                disabled={!editable}
                value={deadline}
                onChange={(e) => setDeadline(e.target.value)}
                className={inputClass}
              />
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1">
                {t.progress} ({progress}%)
              </label>
              <input
                type="number"
                min={0}
                max={100}
                disabled={!editable}
                value={progress}
                onChange={(e) => setProgress(parseInt(e.target.value, 10) || 0)}
                className={`${inputClass} font-mono`}
              />
            </div>
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1">
                {t.leadAuthor}
              </label>
              <select
                disabled={!editable}
                value={leadAuthorId}
                onChange={(e) => setLeadAuthorId(e.target.value)}
                className={inputClass}
              >
                {members.map((m) => (
                  <option key={m.id} value={m.id}>
                    {language === 'zh'
                      ? `${m.nameZh} (${m.titleZh})`
                      : `${m.nameEn} (${m.titleEn})`}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1">
                PI
              </label>
              <select
                disabled={!editable}
                value={piId}
                onChange={(e) => setPiId(e.target.value)}
                className={inputClass}
              >
                {members.map((m) => (
                  <option key={m.id} value={m.id}>
                    {language === 'zh' ? m.nameZh : m.nameEn}
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1">
                {t.targetVenue}
              </label>
              <input
                type="text"
                disabled={!editable}
                value={targetVenue}
                onChange={(e) => setTargetVenue(e.target.value)}
                className={inputClass}
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1">
                {language === 'zh' ? '投稿网址 (Venue URL)' : 'Venue Website URL'}
              </label>
              <div className="flex items-center gap-1.5">
                <input
                  type="url"
                  disabled={!editable}
                  value={targetVenueUrl}
                  onChange={(e) => setTargetVenueUrl(e.target.value)}
                  placeholder="https://..."
                  className={inputClass}
                />
                {resolveVenueUrl(
                  targetVenue,
                  venues,
                  targetVenueUrl || linkedProject?.targetVenueUrl
                ) && (
                  <a
                    href={resolveVenueUrl(
                      targetVenue,
                      venues,
                      targetVenueUrl || linkedProject?.targetVenueUrl
                    )}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="p-2 rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950 text-slate-500 hover:text-indigo-600 dark:hover:text-indigo-400 shrink-0"
                    title={language === 'zh' ? '打开目标期刊/会议官网' : 'Open Venue URL'}
                  >
                    <ExternalLink className="w-3.5 h-3.5" />
                  </a>
                )}
              </div>
            </div>
          </div>

          <div>
            <label className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1">
              {t.methodologyDesc}
            </label>
            <textarea
              rows={3}
              disabled={!editable}
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              className="w-full bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded-xl p-3 text-xs text-slate-900 dark:text-slate-200 placeholder-slate-400 dark:placeholder-slate-600 focus:outline-none focus:border-indigo-500/60 leading-relaxed disabled:opacity-70"
            />
          </div>

          <div className="border-t border-slate-200 dark:border-slate-800 pt-3 space-y-2.5">
            <div className="flex items-center justify-between">
              <label className="text-xs font-medium text-slate-600 dark:text-slate-400">
                {t.checklist}
              </label>
            </div>

            <TaskChecklistTemplateBar
              task={selectedTask}
              currentChecklist={checklist}
              editable={editable}
            />

            <div className="space-y-1.5 mb-2">
              {checklist.map((c) => (
                <div
                  key={c.id}
                  className="flex items-center justify-between gap-2 p-2 rounded-lg bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 text-xs"
                >
                  <div
                    onClick={() => handleToggleSubtask(c.id)}
                    className={`flex items-center gap-2 flex-1 min-w-0 ${
                      editable ? 'cursor-pointer' : 'cursor-default'
                    }`}
                  >
                    <input
                      type="checkbox"
                      checked={c.done}
                      disabled={!editable}
                      onChange={() => {}}
                      className="rounded border-slate-300 dark:border-slate-700 text-emerald-500"
                    />
                    <span
                      className={`truncate ${
                        c.done
                          ? 'line-through text-slate-400 dark:text-slate-500'
                          : 'text-slate-800 dark:text-slate-200'
                      }`}
                    >
                      {c.text}
                    </span>
                  </div>
                  <div className="flex items-center gap-1 shrink-0">
                    <button
                      type="button"
                      onClick={() => {
                        if (!selectedTask.checklist?.some((item) => item.id === c.id)) {
                          updateTask(selectedTask.id, { checklist });
                        }
                        pushChecklistItemToWeeklyTodo({
                          task: { ...selectedTask, checklist },
                          checklistItem: c,
                          memberId: selectedTask.leadAuthor?.id || currentUserId,
                        });
                      }}
                      className="px-1.5 py-0.5 rounded text-[10px] font-medium bg-indigo-500/12 hover:bg-indigo-500/20 text-indigo-700 dark:text-indigo-300 flex items-center gap-0.5"
                      title={language === 'zh' ? '推入本周 To-Do 清单' : 'Push to Weekly To-Do'}
                    >
                      <ListPlus className="w-3 h-3" />
                      <span>{language === 'zh' ? '周待办' : 'To-Do'}</span>
                    </button>
                    {editable && (
                      <button
                        type="button"
                        onClick={() => handleDeleteSubtask(c.id)}
                        className="text-slate-400 hover:text-rose-500 text-xs p-1"
                      >
                        ✕
                      </button>
                    )}
                  </div>
                </div>
              ))}
            </div>

            {editable && (
              <div className="flex gap-2">
                <input
                  type="text"
                  value={newSubtaskText}
                  onChange={(e) => setNewSubtaskText(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      e.preventDefault();
                      handleAddSubtask();
                    }
                  }}
                  placeholder={t.addSubtask}
                  className="flex-1 bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded-lg px-3 py-1.5 text-xs text-slate-900 dark:text-slate-200 placeholder-slate-400 dark:placeholder-slate-600 focus:outline-none focus:border-indigo-500/60"
                />
                <button
                  type="button"
                  onClick={handleAddSubtask}
                  className="px-3 py-1.5 rounded-lg bg-slate-200 dark:bg-slate-800 hover:bg-slate-300 dark:hover:bg-slate-700 text-slate-800 dark:text-slate-200 text-xs font-medium transition-colors"
                >
                  +
                </button>
              </div>
            )}
          </div>

          <div className="border-t border-slate-200 dark:border-slate-800 pt-3">
            <AssetLinksEditor
              value={assets}
              onChange={setAssets}
              disabled={!editable}
              label={t.assets}
              language={language}
            />
          </div>

          <div className="pt-4 border-t border-slate-200 dark:border-slate-800 flex items-center justify-end gap-2">
            <button
              type="button"
              onClick={() => setSelectedTask(null)}
              className="px-4 py-2 rounded-xl text-xs font-medium text-slate-500 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors"
            >
              {t.cancel}
            </button>
            {editable && (
              <button
                type="submit"
                className="flex items-center gap-1.5 px-5 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white font-semibold text-xs shadow-md shadow-indigo-600/30 transition-all"
              >
                <Save className="w-4 h-4" />
                <span>{t.save}</span>
              </button>
            )}
          </div>
        </form>
        )}
      </div>
    </div>
  );
};
