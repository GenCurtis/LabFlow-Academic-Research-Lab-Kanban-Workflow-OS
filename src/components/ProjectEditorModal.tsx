'use client';

import React, { useMemo, useState } from 'react';
import { useLabFlow } from '@/context/LabFlowContext';
import {
  AssetLinks,
  ProjectHandoffEntry,
  ProjectInheritanceLink,
  ProjectItem,
  VisibilityLevel,
  WorkCategory,
  WorkshopTranslationStatus,
} from '@/types';
import {
  CATEGORY_COLOR_PALETTE,
  sanitizeProjectHandoffs,
  sanitizeProjectInheritanceLinks,
} from '@/utils/projectAnalytics';
import { getSafeLeadAuthor, getSafePI } from '@/utils/rbac';
import {
  WORK_CATEGORIES,
  WORK_CATEGORY_META,
  resolveProjectWorkCategory,
} from '@/utils/workCategory';
import { MemberAvatar } from '@/components/MemberAvatar';
import { AssetLinksEditor } from '@/components/AssetLinksEditor';
import { ProjectLineageFields } from '@/components/ProjectLineageFields';
import {
  DEFAULT_OUTREACH_TRACKS,
  OUTREACH_STATUS_META,
  WORKSHOP_TRANSLATION_STATUSES,
  sanitizeWorkshopPrograms,
} from '@/utils/outreachTracks';
import { normalizeExternalUrl, resolveVenueUrl } from '@/utils/venues';
import {
  CalendarClock,
  Camera,
  ExternalLink,
  FolderKanban,
  Trash2,
  X,
} from 'lucide-react';

export interface ProjectEditorModalProps {
  initialProject?: ProjectItem | null;
  seedDraft?: Partial<ProjectItem> | null;
  existingCategories: string[];
  existingDatasets: string[];
  onClose: () => void;
}

export const ProjectEditorModal: React.FC<ProjectEditorModalProps> = ({
  initialProject,
  seedDraft,
  existingCategories,
  existingDatasets,
  onClose,
}) => {
  const {
    members,
    projects,
    stages,
    venues,
    outreachTracks,
    addProject,
    updateProject,
    deleteProject,
    addTask,
    currentUserId,
    language,
    effectiveIsAdmin,
    currentAccessRole,
    addToast,
  } = useLabFlow();
  const isZh = language === 'zh';

  const seed = initialProject || seedDraft || undefined;

  const [title, setTitle] = useState(initialProject?.title || '');
  const [workCategory, setWorkCategory] = useState<WorkCategory>(
    resolveProjectWorkCategory(seed)
  );
  const [partnerOrg, setPartnerOrg] = useState(seed?.partnerOrg || '');
  const [milestoneNode, setMilestoneNode] = useState(seed?.milestoneNode || '');
  const [visibility, setVisibility] = useState<VisibilityLevel>(seed?.visibility || 'PUBLIC');
  const [tag, setTag] = useState(initialProject?.tag || '');
  const [category, setCategory] = useState(seed?.category || existingCategories[0] || '');
  const [categoryColor, setCategoryColor] = useState(
    seed?.categoryColor || CATEGORY_COLOR_PALETTE[0]
  );
  const [targetVenue, setTargetVenue] = useState(seed?.targetVenue || '');
  const [targetVenueUrl, setTargetVenueUrl] = useState(seed?.targetVenueUrl || '');
  const [submissionDeadline, setSubmissionDeadline] = useState(
    initialProject?.submissionDeadline || ''
  );
  const [status, setStatus] = useState(seed?.status || stages[0]?.id || 'IDEATION');
  const [leadAuthorId, setLeadAuthorId] = useState(
    seed?.leadAuthorId || currentUserId || members[0]?.id || ''
  );
  const [piId, setPiId] = useState(
    seed?.piId ||
      members.find((m) => m.role === 'PI' || m.accessRole === 'ADMIN_PI')?.id ||
      members[0]?.id ||
      ''
  );
  const [memberIds, setMemberIds] = useState<string[]>(
    seed?.memberIds ||
      Array.from(new Set([seed?.leadAuthorId || currentUserId].filter(Boolean)))
  );
  const [abstract, setAbstract] = useState(initialProject?.abstract || '');
  const [researchQuestion, setResearchQuestion] = useState(
    initialProject?.researchQuestion || ''
  );
  const [sharedDataset, setSharedDataset] = useState(seed?.sharedDataset || '');
  const [assets, setAssets] = useState<AssetLinks>(seed?.assets || {});
  const availableOutreachTracks = useMemo(
    () =>
      Array.from(
        new Set([
          ...(outreachTracks.length > 0 ? outreachTracks : DEFAULT_OUTREACH_TRACKS),
          ...(seed?.workshopPrograms || []),
        ])
      ),
    [outreachTracks, seed]
  );
  const [workshopPrograms, setWorkshopPrograms] = useState<string[]>(() =>
    sanitizeWorkshopPrograms(seed?.workshopPrograms)
  );
  const [workshopTranslationStatus, setWorkshopTranslationStatus] = useState<
    WorkshopTranslationStatus | undefined
  >(seed?.workshopTranslationStatus);
  const [workshopTargetDate, setWorkshopTargetDate] = useState(seed?.workshopTargetDate || '');
  const [handoffHistory, setHandoffHistory] = useState<ProjectHandoffEntry[]>(
    () => seed?.handoffHistory || []
  );
  const [inheritedFrom, setInheritedFrom] = useState<ProjectInheritanceLink[]>(
    () => seed?.inheritedFrom || []
  );
  const [createStarterTask, setCreateStarterTask] = useState(!initialProject);

  const candidateParents = useMemo(
    () => projects.filter((p) => p.id !== initialProject?.id),
    [projects, initialProject]
  );

  const toggleMember = (id: string) => {
    setMemberIds((prev) =>
      prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id]
    );
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!title.trim()) return;
    const normalizedMembers = Array.from(
      new Set([...memberIds, leadAuthorId, piId].filter(Boolean))
    );
    const cleanedHandoffs = sanitizeProjectHandoffs(handoffHistory);
    const cleanedInherited = sanitizeProjectInheritanceLinks(
      inheritedFrom,
      initialProject?.id
    );
    const resolvedVenue =
      targetVenue.trim() ||
      (workCategory === 'HORIZONTAL_PROJECT'
        ? 'Enterprise Delivery'
        : workCategory === 'VERTICAL_PROJECT'
          ? 'Grant Milestone'
          : 'Target Venue');
    const resolvedVenueUrl = normalizeExternalUrl(targetVenueUrl);
    const cleanedOutreach = sanitizeWorkshopPrograms(workshopPrograms);
    const payload = {
      title: title.trim(),
      workCategory,
      partnerOrg: partnerOrg.trim() || undefined,
      milestoneNode: milestoneNode.trim() || undefined,
      tag: tag.trim() || title.trim().split(/\s+/)[0]?.slice(0, 14) || 'Project',
      category: category.trim() || undefined,
      categoryColor,
      memberIds: normalizedMembers,
      targetVenue: resolvedVenue,
      targetVenueUrl: resolvedVenueUrl,
      submissionDeadline: submissionDeadline || undefined,
      status,
      leadAuthorId,
      piId,
      abstract: abstract.trim() || undefined,
      researchQuestion: researchQuestion.trim() || undefined,
      sharedDataset: sharedDataset.trim() || undefined,
      handoffHistory: cleanedHandoffs.length > 0 ? cleanedHandoffs : undefined,
      inheritedFrom: cleanedInherited.length > 0 ? cleanedInherited : undefined,
      workshopPrograms: cleanedOutreach.length > 0 ? cleanedOutreach : undefined,
      workshopTranslationStatus:
        cleanedOutreach.length > 0 || workshopTranslationStatus
          ? workshopTranslationStatus || 'IN_PREP'
          : undefined,
      workshopTargetDate: workshopTargetDate || undefined,
      assets,
      visibility,
    };

    if (initialProject) {
      updateProject(initialProject.id, payload);
    } else {
      const created = addProject(payload);
      if (createStarterTask) {
        const starterLead = getSafeLeadAuthor(members, leadAuthorId || currentUserId);
        const starterPI =
          members.find((m) => m.id === piId) || getSafePI(members);
        if (starterLead && starterPI) {
          const todayIso = new Date().toISOString().slice(0, 10);
          const fallbackDeadline = new Date(Date.now() + 14 * 86400000)
            .toISOString()
            .slice(0, 10);
          addTask({
            title:
              created.milestoneNode ||
              `${created.title} — ${isZh ? '首期推进任务' : 'Initial Milestone'}`,
            description: created.researchQuestion || created.abstract,
            workCategory: resolveProjectWorkCategory(created),
            partnerOrg: created.partnerOrg,
            milestoneNode: created.milestoneNode,
            stage: created.status || stages[0]?.id || 'IDEATION',
            priority: 'MEDIUM',
            projectId: created.id,
            projectTag: created.tag,
            targetVenue: created.targetVenue,
            targetVenueUrl: created.targetVenueUrl || resolveVenueUrl(created.targetVenue, venues),
            startDate: todayIso,
            deadline: created.submissionDeadline || fallbackDeadline,
            progress: 0,
            leadAuthor: starterLead,
            pi: starterPI,
            visibility: created.visibility || 'PUBLIC',
            assets: created.assets || {},
            isBlocked: false,
            order: 0,
            tags: [created.tag].filter(Boolean),
          });
        }
      }
    }
    onClose();
  };

  const handleFreezeSnapshot = async () => {
    if (!initialProject) return;
    try {
      const res = await fetch(`/api/projects/${initialProject.id}/snapshot`, {
        method: 'POST',
      });
      const body = (await res.json().catch(() => ({}))) as {
        snapshot?: { hash?: string };
        error?: string;
      };
      if (!res.ok) {
        addToast(
          isZh ? '快照失败' : 'Snapshot failed',
          body.error || (isZh ? '请确认项目权限' : 'Check project permissions'),
          'warning'
        );
        return;
      }
      addToast(
        isZh ? '项目快照已冻结' : 'Project snapshot frozen',
        body.snapshot?.hash ? body.snapshot.hash.slice(0, 12) : '',
        'success'
      );
    } catch {
      addToast(
        isZh ? '快照失败' : 'Snapshot failed',
        isZh ? '无法连接服务器' : 'Could not reach the server',
        'warning'
      );
    }
  };

  const inputClass =
    'w-full bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded-xl px-3 py-2 text-xs text-slate-900 dark:text-slate-100 focus:outline-none focus:border-indigo-500';

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-950/60 dark:bg-slate-950/80 backdrop-blur-sm animate-in fade-in duration-150">
      <div className="relative w-full max-w-2xl rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-2xl p-6 text-slate-900 dark:text-slate-100 max-h-[90vh] overflow-y-auto">
        <button
          type="button"
          onClick={onClose}
          className="absolute right-4 top-4 p-1.5 rounded-lg text-slate-400 hover:text-slate-600 dark:hover:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800"
        >
          <X className="w-5 h-5" />
        </button>

        <div className="flex items-center gap-2.5 mb-5">
          <div className="p-2 rounded-xl bg-indigo-500/15 border border-indigo-500/30 text-indigo-600 dark:text-indigo-400">
            <FolderKanban className="w-5 h-5" />
          </div>
          <div>
            <h3 className="text-base font-bold">
              {initialProject
                ? isZh
                  ? '编辑课题项目与大类归属'
                  : 'Edit Project & Category'
                : isZh
                ? '新建课题项目并归类'
                : 'New Categorized Project'}
            </h3>
            <p className="text-[11px] text-slate-500 dark:text-slate-400">
              {isZh
                ? '设置项目所属大类、负责人及联合参与人员，架构树与人数统计将实时更新。'
                : 'Assign category direction and participating members to update headcounts & architecture tree.'}
            </p>
          </div>
        </div>

        <form onSubmit={handleSubmit} className="space-y-4">
          {/* Work Category Selector (Paper vs Vertical vs Horizontal) */}
          <div>
            <label className="block text-xs font-medium text-slate-600 dark:text-slate-300 mb-1.5">
              {isZh ? '业务类别 *' : 'Work Category *'}
            </label>
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
              {WORK_CATEGORIES.map((cat) => {
                const meta = WORK_CATEGORY_META[cat];
                const active = workCategory === cat;
                return (
                  <button
                    key={cat}
                    type="button"
                    onClick={() => {
                      setWorkCategory(cat);
                      if (!initialProject && cat === 'HORIZONTAL_PROJECT' && visibility === 'PUBLIC') {
                        setVisibility('TEAM_ONLY');
                      }
                    }}
                    className={`p-2.5 rounded-xl border text-left transition-colors ${
                      active
                        ? 'border-indigo-500 bg-indigo-50/70 dark:bg-indigo-950/40 text-indigo-800 dark:text-indigo-200'
                        : 'border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/60 text-slate-600 dark:text-slate-400 hover:border-slate-300 dark:hover:border-slate-700'
                    }`}
                  >
                    <div className="text-xs font-semibold">
                      {isZh ? meta.labelZh : meta.labelEn}
                    </div>
                    <div className="text-[10px] opacity-75 mt-0.5 line-clamp-1">
                      {isZh ? meta.descZh : meta.descEn}
                    </div>
                  </button>
                );
              })}
            </div>
          </div>

          <div>
            <label className="block text-xs font-medium text-slate-600 dark:text-slate-300 mb-1">
              {workCategory === 'PAPER'
                ? isZh
                  ? '学术论文完整题目 *'
                  : 'Paper Title *'
                : isZh
                  ? '科研 / 合作项目名称 *'
                  : 'Project Title *'}
            </label>
            <input
              type="text"
              required
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder={
                workCategory === 'HORIZONTAL_PROJECT'
                  ? isZh
                    ? '例如：XX 企业产线视觉质检系统研发项目'
                    : 'Enterprise project title'
                  : workCategory === 'VERTICAL_PROJECT'
                    ? isZh
                      ? '例如：国家自然科学基金面上项目子课题'
                      : 'Vertical grant project title'
                    : isZh
                      ? '例如：基于多智能体共识的具身调度算法研究'
                      : 'Paper title'
              }
              className={inputClass}
            />
          </div>

          {workCategory !== 'PAPER' && (
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/50 p-3">
              <div>
                <label className="block text-xs font-medium text-slate-600 dark:text-slate-300 mb-1">
                  {workCategory === 'HORIZONTAL_PROJECT'
                    ? isZh
                      ? '合作企业 / 甲方单位'
                      : 'Enterprise Partner / Client'
                    : isZh
                      ? '立项资助单位 / 计划来源'
                      : 'Funding Agency / Sponsor'}
                </label>
                <input
                  type="text"
                  value={partnerOrg}
                  onChange={(e) => setPartnerOrg(e.target.value)}
                  placeholder={
                    workCategory === 'HORIZONTAL_PROJECT'
                      ? isZh
                        ? '例如：XX 智造科技有限公司'
                        : 'e.g. Acme Robotics Co.'
                      : isZh
                        ? '例如：国家自然科学基金委 / 科技部'
                        : 'e.g. NSFC / MOST'
                  }
                  className={inputClass}
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-600 dark:text-slate-300 mb-1">
                  {workCategory === 'HORIZONTAL_PROJECT'
                    ? isZh
                      ? '合同时间节点 / 阶段交付要求'
                      : 'Strict Time-Node / Delivery Requirement'
                    : isZh
                      ? '核心考核节点 / 验收要求'
                      : 'Grant Milestone / Review Requirement'}
                </label>
                <input
                  type="text"
                  value={milestoneNode}
                  onChange={(e) => setMilestoneNode(e.target.value)}
                  placeholder={
                    workCategory === 'HORIZONTAL_PROJECT'
                      ? isZh
                        ? '例如：Q3 完成现场联调验收并交付原型包'
                        : 'e.g. On-site acceptance test by Q3'
                      : isZh
                        ? '例如：年度进展报告与原型指标考核'
                        : 'e.g. Annual review & milestone report'
                  }
                  className={inputClass}
                />
              </div>
            </div>
          )}

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <div className="sm:col-span-2">
              <label className="block text-xs font-medium text-slate-600 dark:text-slate-300 mb-1">
                {isZh ? '所属研究大类（可选已有或输入新大类）' : 'Research Category'}
              </label>
              <input
                type="text"
                list="labflow-existing-categories"
                value={category}
                onChange={(e) => setCategory(e.target.value)}
                placeholder={isZh ? '如：具身智能 / 分布式优化 / 计量实证' : 'e.g. Embodied AI'}
                className={inputClass}
              />
              <datalist id="labflow-existing-categories">
                {existingCategories.map((c) => (
                  <option key={c} value={c} />
                ))}
              </datalist>
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-600 dark:text-slate-300 mb-1">
                {isZh ? '大类颜色标识' : 'Category Color'}
              </label>
              <div className="flex items-center gap-1.5 flex-wrap pt-1">
                {CATEGORY_COLOR_PALETTE.map((hex) => (
                  <button
                    key={hex}
                    type="button"
                    onClick={() => setCategoryColor(hex)}
                    className={`w-6 h-6 rounded-full transition-transform ${
                      categoryColor === hex ? 'ring-2 ring-offset-2 ring-indigo-500 scale-110' : 'opacity-80 hover:opacity-100'
                    }`}
                    style={{ backgroundColor: hex }}
                  />
                ))}
              </div>
            </div>
          </div>

          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
            <div>
              <label className="block text-xs font-medium text-slate-600 dark:text-slate-300 mb-1">
                {isZh ? '简称标签' : 'Badge Tag'}
              </label>
              <input
                type="text"
                value={tag}
                onChange={(e) => setTag(e.target.value)}
                placeholder="AAAI '27"
                className={inputClass}
              />
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-600 dark:text-slate-300 mb-1">
                {workCategory === 'PAPER'
                  ? isZh
                    ? '目标期刊 / 会议'
                    : 'Target Venue'
                  : isZh
                    ? '项目编号 / 对接标识'
                    : 'Grant / Delivery Code'}
              </label>
              <input
                type="text"
                value={targetVenue}
                onChange={(e) => setTargetVenue(e.target.value)}
                placeholder={workCategory === 'PAPER' ? 'NeurIPS 2027' : '2026-Q3'}
                className={inputClass}
              />
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-600 dark:text-slate-300 mb-1">
                {isZh ? '投稿 / 官网链接' : 'Venue Website URL'}
              </label>
              <div className="flex items-center gap-1">
                <input
                  type="url"
                  value={targetVenueUrl}
                  onChange={(e) => setTargetVenueUrl(e.target.value)}
                  placeholder="https://..."
                  className={inputClass}
                />
                {resolveVenueUrl(targetVenue, venues, targetVenueUrl) && (
                  <a
                    href={resolveVenueUrl(targetVenue, venues, targetVenueUrl)}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="p-2 rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950 text-slate-500 hover:text-indigo-600 dark:hover:text-indigo-400 shrink-0"
                    title={isZh ? '打开网址' : 'Open URL'}
                  >
                    <ExternalLink className="w-3.5 h-3.5" />
                  </a>
                )}
              </div>
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-600 dark:text-slate-300 mb-1">
                {isZh ? '当前阶段' : 'Stage'}
              </label>
              <select
                value={status}
                onChange={(e) => setStatus(e.target.value)}
                className={inputClass}
              >
                {stages.map((s) => (
                  <option key={s.id} value={s.id}>
                    {isZh ? s.labelZh : s.labelEn}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-600 dark:text-slate-300 mb-1">
                {workCategory === 'HORIZONTAL_PROJECT'
                  ? isZh
                    ? '刚性交付节点日'
                    : 'Delivery DDL'
                  : workCategory === 'VERTICAL_PROJECT'
                    ? isZh
                      ? '结题 / 节点截止日'
                      : 'Grant DDL'
                    : isZh
                      ? '投稿截稿日'
                      : 'Deadline'}
              </label>
              <input
                type="date"
                value={submissionDeadline}
                onChange={(e) => setSubmissionDeadline(e.target.value)}
                className={inputClass}
              />
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <div>
              <label className="block text-xs font-medium text-slate-600 dark:text-slate-300 mb-1">
                {isZh ? '可见范围' : 'Visibility'}
              </label>
              <select
                value={visibility}
                onChange={(e) => setVisibility(e.target.value as VisibilityLevel)}
                className={inputClass}
              >
                <option value="PUBLIC">{isZh ? '🌐 公开（组内可见）' : 'Public'}</option>
                <option value="TEAM_ONLY">{isZh ? '👥 仅项目成员' : 'Team Only'}</option>
                <option value="PI_ONLY">{isZh ? '🔒 隐私（仅自己与导师）' : 'Private (Self & PI)'}</option>
              </select>
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-600 dark:text-slate-300 mb-1">
                {isZh ? '第一作者 / 主责人' : 'Lead Author'}
              </label>
              <select
                value={leadAuthorId}
                onChange={(e) => setLeadAuthorId(e.target.value)}
                className={inputClass}
              >
                {members.map((m) => (
                  <option key={m.id} value={m.id}>
                    {isZh ? m.nameZh : m.nameEn}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-600 dark:text-slate-300 mb-1">
                {isZh ? '指导导师 (PI)' : 'Supervisor / PI'}
              </label>
              <select
                value={piId}
                onChange={(e) => setPiId(e.target.value)}
                className={inputClass}
              >
                {members.map((m) => (
                  <option key={m.id} value={m.id}>
                    {isZh ? m.nameZh : m.nameEn}
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div>
            <label className="block text-xs font-medium text-slate-600 dark:text-slate-300 mb-1.5">
              {isZh
                ? `项目联合负责 / 参与成员（已勾选 ${memberIds.length} 人）`
                : `Project Team Members (${memberIds.length} selected)`}
            </label>
            <div className="flex flex-wrap gap-2 p-3 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800">
              {members.map((m) => {
                const selected =
                  memberIds.includes(m.id) || leadAuthorId === m.id || piId === m.id;
                return (
                  <button
                    key={m.id}
                    type="button"
                    onClick={() => toggleMember(m.id)}
                    className={`flex items-center gap-1.5 px-2.5 py-1 rounded-full border text-xs transition-all ${
                      selected
                        ? 'bg-indigo-600/15 border-indigo-500 text-indigo-700 dark:text-indigo-200 font-semibold'
                        : 'bg-white dark:bg-slate-900 border-slate-200 dark:border-slate-800 text-slate-600 dark:text-slate-400 hover:border-slate-300'
                    }`}
                  >
                    <MemberAvatar member={m} size="xs" />
                    <span>{isZh ? m.nameZh : m.nameEn}</span>
                  </button>
                );
              })}
            </div>
          </div>

          <div>
            <label className="block text-xs font-medium text-slate-600 dark:text-slate-300 mb-1">
              {isZh ? '核心研究问题 (Research Question)' : 'Core Research Question'}
            </label>
            <input
              type="text"
              value={researchQuestion}
              onChange={(e) => setResearchQuestion(e.target.value)}
              placeholder={
                isZh
                  ? '例如：零售商是否准确理解农户优先级，还是存在认知偏差？'
                  : '1-sentence core research question driving this project'
              }
              className={inputClass}
            />
          </div>

          <div>
            <label className="block text-xs font-medium text-slate-600 dark:text-slate-300 mb-1">
              {isZh ? '共享数据集 / 数据仓（跨课题复用）' : 'Shared Dataset / Vault'}
            </label>
            <input
              type="text"
              list="labflow-existing-datasets"
              value={sharedDataset}
              onChange={(e) => setSharedDataset(e.target.value)}
              placeholder={
                isZh
                  ? '例如：Large Commercial Producer Survey'
                  : 'e.g. Large Commercial Producer Survey'
              }
              className={inputClass}
            />
            <datalist id="labflow-existing-datasets">
              {existingDatasets.map((ds) => (
                <option key={ds} value={ds} />
              ))}
            </datalist>
          </div>

          <div>
            <label className="block text-xs font-medium text-slate-600 dark:text-slate-300 mb-1">
              {isZh ? '课题摘要与目标说明' : 'Abstract / Scope'}
            </label>
            <textarea
              rows={2}
              value={abstract}
              onChange={(e) => setAbstract(e.target.value)}
              className={inputClass}
            />
          </div>

          <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/60 p-3">
            <AssetLinksEditor
              value={assets}
              onChange={setAssets}
              label={isZh ? '课题共享外链与仓库 (Custom Assets)' : 'Project Links & Resources'}
              language={language}
            />
          </div>

          {/* Outreach & Workshops Downstream Translation Tracks */}
          <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/60 p-3 space-y-2.5">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-1.5 text-xs font-semibold text-slate-700 dark:text-slate-200">
                <CalendarClock className="w-3.5 h-3.5 text-indigo-500" />
                <span>
                  {isZh
                    ? '成果转化与外联出口 (Outreach & Workshops)'
                    : 'Outreach & Translation Tracks (Workshops / Partners)'}
                </span>
              </div>
              <span className="text-[10px] text-slate-500 dark:text-slate-400">
                {isZh ? '勾选关联出口以进入排期视图' : 'Select tracks to schedule downstream'}
              </span>
            </div>

            <div className="flex flex-wrap gap-1.5">
              {availableOutreachTracks.map((track) => {
                const selected = workshopPrograms.includes(track);
                return (
                  <button
                    key={track}
                    type="button"
                    onClick={() =>
                      setWorkshopPrograms((prev) =>
                        prev.includes(track)
                          ? prev.filter((item) => item !== track)
                          : [...prev, track]
                      )
                    }
                    className={`px-2.5 py-1 rounded-full border text-[11px] font-medium transition-colors ${
                      selected
                        ? 'bg-indigo-600 text-white border-indigo-600 shadow-xs'
                        : 'bg-white dark:bg-slate-900 text-slate-600 dark:text-slate-300 border-slate-200 dark:border-slate-800 hover:border-indigo-400'
                    }`}
                  >
                    {track}
                  </button>
                );
              })}
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 pt-1">
              <div>
                <label className="block text-[11px] font-medium text-slate-600 dark:text-slate-300 mb-1">
                  {isZh ? '转化排期状态' : 'Translation Status'}
                </label>
                <select
                  value={workshopTranslationStatus || ''}
                  onChange={(e) =>
                    setWorkshopTranslationStatus(
                      (e.target.value || undefined) as WorkshopTranslationStatus | undefined
                    )
                  }
                  className={inputClass}
                >
                  <option value="">
                    {isZh ? '暂未设定状态' : 'Not scheduled yet'}
                  </option>
                  {WORKSHOP_TRANSLATION_STATUSES.map((st) => {
                    const meta = OUTREACH_STATUS_META[st];
                    return (
                      <option key={st} value={st}>
                        {isZh ? meta.labelZh : meta.labelEn}
                      </option>
                    );
                  })}
                </select>
              </div>
              <div>
                <label className="block text-[11px] font-medium text-slate-600 dark:text-slate-300 mb-1">
                  {isZh ? '目标汇报 / 落地日期' : 'Target Presentation / Delivery Date'}
                </label>
                <input
                  type="date"
                  value={workshopTargetDate}
                  onChange={(e) => setWorkshopTargetDate(e.target.value)}
                  className={inputClass}
                />
              </div>
            </div>
          </div>

          <ProjectLineageFields
            members={members}
            candidateParents={candidateParents}
            handoffHistory={handoffHistory}
            inheritedFrom={inheritedFrom}
            leadAuthorId={leadAuthorId}
            language={language}
            onChangeHandoffHistory={setHandoffHistory}
            onChangeInheritedFrom={setInheritedFrom}
          />

          {!initialProject && (
            <label className="flex items-center gap-2 rounded-xl border border-indigo-500/20 bg-indigo-500/5 px-3 py-2 text-xs text-slate-700 dark:text-slate-200 cursor-pointer">
              <input
                type="checkbox"
                checked={createStarterTask}
                onChange={(e) => setCreateStarterTask(e.target.checked)}
                className="rounded border-slate-300 text-indigo-600 focus:ring-indigo-500"
              />
              <span>
                {isZh
                  ? '同时在 Tasks 看板中创建首条里程碑任务卡片（确保新项目立即同步到 Tasks）'
                  : 'Also create an initial milestone card on the Tasks board (so it appears immediately in Tasks)'}
              </span>
            </label>
          )}

          <div className="flex items-center justify-between pt-3 border-t border-slate-200 dark:border-slate-800">
            <div>
              {initialProject &&
                (effectiveIsAdmin ||
                  ((currentAccessRole === 'SYS_ADMIN' || currentAccessRole === 'PROJECT_LEAD') &&
                    initialProject.visibility !== 'PI_ONLY')) && (
                <button
                  type="button"
                  onClick={() => {
                    if (
                      confirm(
                        isZh
                          ? `确认删除项目「${initialProject.title}」吗？`
                          : `Delete project "${initialProject.title}"?`
                      )
                    ) {
                      deleteProject(initialProject.id);
                      onClose();
                    }
                  }}
                  className="flex items-center gap-1 px-3 py-1.5 rounded-lg text-xs text-rose-600 hover:bg-rose-500/10 font-semibold"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                  <span>{isZh ? '删除项目' : 'Delete'}</span>
                </button>
              )}
            </div>

            <div className="flex items-center gap-2">
              {initialProject &&
                (effectiveIsAdmin ||
                  currentAccessRole === 'SYS_ADMIN' ||
                  initialProject.leadAuthorId === currentUserId ||
                  initialProject.piId === currentUserId) && (
                  <button
                    type="button"
                    onClick={() => void handleFreezeSnapshot()}
                    className="flex items-center gap-1 px-3 py-1.5 rounded-xl bg-emerald-50 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-300 border border-emerald-200 dark:border-emerald-800 text-xs font-semibold"
                  >
                    <Camera className="w-3.5 h-3.5" />
                    <span>{isZh ? '冻结快照' : 'Freeze snapshot'}</span>
                  </button>
                )}
              <button
                type="button"
                onClick={onClose}
                className="px-4 py-1.5 rounded-xl bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-200 text-xs font-medium"
              >
                {isZh ? '取消' : 'Cancel'}
              </button>
              <button
                type="submit"
                className="px-4 py-1.5 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-semibold shadow-sm"
              >
                {isZh ? '保存项目设置' : 'Save Project'}
              </button>
            </div>
          </div>
        </form>
      </div>
    </div>
  );
};
