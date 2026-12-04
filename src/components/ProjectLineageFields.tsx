'use client';

import React from 'react';
import {
  LabMember,
  Language,
  ProjectHandoffEntry,
  ProjectHandoffStatus,
  ProjectInheritanceLink,
  ProjectInheritanceType,
  ProjectItem,
} from '@/types';
import { getMemberDisplayName } from '@/utils/avatar';
import { GitFork, History, Plus, Trash2 } from 'lucide-react';

interface ProjectLineageFieldsProps {
  members: LabMember[];
  candidateParents: ProjectItem[];
  handoffHistory: ProjectHandoffEntry[];
  inheritedFrom: ProjectInheritanceLink[];
  leadAuthorId: string;
  language: Language;
  onChangeHandoffHistory: React.Dispatch<React.SetStateAction<ProjectHandoffEntry[]>>;
  onChangeInheritedFrom: React.Dispatch<React.SetStateAction<ProjectInheritanceLink[]>>;
}

export const ProjectLineageFields: React.FC<ProjectLineageFieldsProps> = ({
  members,
  candidateParents,
  handoffHistory,
  inheritedFrom,
  leadAuthorId,
  language,
  onChangeHandoffHistory,
  onChangeInheritedFrom,
}) => {
  const isZh = language === 'zh';

  const handleAddHandoff = () => {
    const leadMember = members.find((m) => m.id === leadAuthorId) || members[0];
    onChangeHandoffHistory((prev) => [
      ...prev,
      {
        id: `ho-${Date.now()}-${prev.length + 1}`,
        term: isZh ? '2026 秋季' : 'Fall 2026',
        memberId: leadMember?.id,
        memberName: leadMember ? getMemberDisplayName(leadMember, language, leadMember.id) : '',
        roleLabel: isZh ? '阶段负责' : 'Term Lead',
        phaseSummary: '',
        status: 'ACTIVE',
      },
    ]);
  };

  const handleUpdateHandoff = (id: string, patch: Partial<ProjectHandoffEntry>) => {
    onChangeHandoffHistory((prev) =>
      prev.map((item) => (item.id === id ? { ...item, ...patch } : item))
    );
  };

  const handleRemoveHandoff = (id: string) => {
    onChangeHandoffHistory((prev) => prev.filter((item) => item.id !== id));
  };

  const handleAddInheritanceLink = () => {
    const defaultParent = candidateParents[0];
    if (!defaultParent) return;
    onChangeInheritedFrom((prev) => [
      ...prev,
      {
        id: `inh-${Date.now()}-${prev.length + 1}`,
        parentProjectId: defaultParent.id,
        relationType: 'SPINOFF',
        fromTerm: defaultParent.handoffHistory?.[0]?.term || '',
        toTerm: handoffHistory[0]?.term || '',
        note: '',
      },
    ]);
  };

  const handleUpdateInheritanceLink = (
    id: string,
    patch: Partial<ProjectInheritanceLink>
  ) => {
    onChangeInheritedFrom((prev) =>
      prev.map((item) => (item.id === id ? { ...item, ...patch } : item))
    );
  };

  const handleRemoveInheritanceLink = (id: string) => {
    onChangeInheritedFrom((prev) => prev.filter((item) => item.id !== id));
  };

  return (
    <>
      {/* Cross-Term Baton Handoff Timeline */}
      <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/60 p-3 space-y-2.5">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-1.5 text-xs font-semibold text-slate-700 dark:text-slate-200">
            <History className="w-3.5 h-3.5 text-indigo-500" />
            <span>
              {isZh
                ? '跨学期接力时间线（记录不同阶段负责人与交接备忘）'
                : 'Cross-Term Handoff Timeline (Multi-Semester Contributors)'}
            </span>
          </div>
          <button
            type="button"
            onClick={handleAddHandoff}
            className="px-2.5 py-1 rounded-lg bg-indigo-600/10 hover:bg-indigo-600/20 text-indigo-700 dark:text-indigo-300 text-[11px] font-semibold flex items-center gap-1"
          >
            <Plus className="w-3 h-3" />
            <span>{isZh ? '添加接力记录' : 'Add Term Entry'}</span>
          </button>
        </div>

        {handoffHistory.length === 0 ? (
          <p className="text-[11px] text-slate-400">
            {isZh
              ? '暂无跨期接力记录；如本项目由多位同学跨学期接续完成，可在此按时间顺序列出。'
              : 'No handoff entries yet. Add chronological term records when multiple students work across semesters.'}
          </p>
        ) : (
          <div className="space-y-2">
            {handoffHistory.map((entry) => (
              <div
                key={entry.id}
                className="p-2.5 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 space-y-2"
              >
                <div className="grid grid-cols-1 sm:grid-cols-12 gap-2 items-center">
                  <input
                    type="text"
                    value={entry.term}
                    onChange={(e) => handleUpdateHandoff(entry.id, { term: e.target.value })}
                    placeholder="Spring 2026"
                    className="sm:col-span-3 bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded-lg px-2 py-1 text-xs"
                  />
                  <div className="sm:col-span-4 flex items-center gap-1">
                    <input
                      type="text"
                      value={entry.memberName}
                      onChange={(e) => {
                        const typed = e.target.value;
                        const matched = members.find(
                          (m) =>
                            m.nameEn.toLowerCase() === typed.trim().toLowerCase() ||
                            m.nameZh === typed.trim()
                        );
                        handleUpdateHandoff(entry.id, {
                          memberName: typed,
                          memberId: matched?.id,
                        });
                      }}
                      placeholder={isZh ? '成员/前任姓名' : 'Contributor / Alumni name'}
                      className="w-full bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded-lg px-2 py-1 text-xs"
                    />
                    <select
                      aria-label={isZh ? '从成员库选择' : 'Pick roster member'}
                      value={entry.memberId || ''}
                      onChange={(e) => {
                        const picked = members.find((m) => m.id === e.target.value);
                        if (picked) {
                          handleUpdateHandoff(entry.id, {
                            memberId: picked.id,
                            memberName: getMemberDisplayName(picked, language, picked.id),
                          });
                        }
                      }}
                      className="w-7 bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded-lg px-1 py-1 text-[11px]"
                      title={isZh ? '从当前成员列表快速填入' : 'Quick fill from roster'}
                    >
                      <option value="">+</option>
                      {members.map((m) => (
                        <option key={m.id} value={m.id}>
                          {getMemberDisplayName(m, language, m.id)}
                        </option>
                      ))}
                    </select>
                  </div>
                  <select
                    value={entry.status}
                    onChange={(e) =>
                      handleUpdateHandoff(entry.id, {
                        status: e.target.value as ProjectHandoffStatus,
                      })
                    }
                    className="sm:col-span-4 bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded-lg px-2 py-1 text-xs"
                  >
                    <option value="ACTIVE">{isZh ? '本期主责 (Active)' : 'Active Lead'}</option>
                    <option value="CO_LEAD">{isZh ? '联合主责 (Co-Lead)' : 'Co-Lead'}</option>
                    <option value="HANDED_OFF">{isZh ? '已交接 (Handed Off)' : 'Handed Off'}</option>
                  </select>
                  <button
                    type="button"
                    onClick={() => handleRemoveHandoff(entry.id)}
                    className="sm:col-span-1 p-1 text-slate-400 hover:text-rose-500 justify-self-end"
                    title={isZh ? '删除此条' : 'Remove'}
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                  <input
                    type="text"
                    value={entry.roleLabel || ''}
                    onChange={(e) =>
                      handleUpdateHandoff(entry.id, { roleLabel: e.target.value })
                    }
                    placeholder={isZh ? '阶段角色（如 Framing & Survey）' : 'Role (e.g. Prior Lead)'}
                    className="bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded-lg px-2 py-1 text-[11px]"
                  />
                  <input
                    type="text"
                    value={entry.phaseSummary || ''}
                    onChange={(e) =>
                      handleUpdateHandoff(entry.id, { phaseSummary: e.target.value })
                    }
                    placeholder={
                      isZh
                        ? '交接摘要（已完成内容 / 下步关注点）'
                        : 'Handoff summary (outputs completed / next focus)'
                    }
                    className="bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded-lg px-2 py-1 text-[11px]"
                  />
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Project-to-Project Inheritance / Spinoff Selector */}
      <div className="space-y-2 rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/60 p-3">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-1.5">
            <GitFork className="w-3.5 h-3.5 text-indigo-500" />
            <span className="text-xs font-semibold text-slate-700 dark:text-slate-200">
              {isZh
                ? '继承自前置项目 (Project Lineage / Spinoff)'
                : 'Inherited From Prior Projects (Cross-Project Lineage)'}
            </span>
          </div>
          <button
            type="button"
            disabled={candidateParents.length === 0}
            onClick={handleAddInheritanceLink}
            className="flex items-center gap-1 px-2.5 py-1 rounded-lg bg-indigo-500/15 text-indigo-700 dark:text-indigo-300 text-[11px] font-semibold hover:bg-indigo-500/25 disabled:opacity-40"
          >
            <Plus className="w-3 h-3" />
            <span>{isZh ? '添加继承关系' : 'Add Parent Link'}</span>
          </button>
        </div>

        {inheritedFrom.length === 0 ? (
          <p className="text-[11px] text-slate-400">
            {isZh
              ? '如果本项目延续或衍生自上学期某课题/数据（支持多选），可点击上方添加，将在「学期继承图谱」中连线展示。'
              : 'Optional: link one or more prior projects this work continues or spins off from to draw cross-term lineage.'}
          </p>
        ) : (
          <div className="space-y-2">
            {inheritedFrom.map((link) => (
              <div
                key={link.id}
                className="rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-2.5 space-y-2"
              >
                <div className="grid grid-cols-1 sm:grid-cols-12 gap-2 items-center">
                  <select
                    value={link.parentProjectId}
                    onChange={(e) =>
                      handleUpdateInheritanceLink(link.id, {
                        parentProjectId: e.target.value,
                      })
                    }
                    className="sm:col-span-6 bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded-lg px-2 py-1 text-xs"
                  >
                    {candidateParents.map((p) => (
                      <option key={p.id} value={p.id}>
                        [{p.tag}] {p.title}
                      </option>
                    ))}
                  </select>

                  <select
                    value={link.relationType}
                    onChange={(e) =>
                      handleUpdateInheritanceLink(link.id, {
                        relationType: e.target.value as ProjectInheritanceType,
                      })
                    }
                    className="sm:col-span-5 bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded-lg px-2 py-1 text-xs"
                  >
                    <option value="SPINOFF">
                      {isZh ? '衍生新课题 (Spinoff)' : 'Spinoff Track'}
                    </option>
                    <option value="CONTINUATION">
                      {isZh ? '延续深化 (Continuation)' : 'Continuation'}
                    </option>
                    <option value="METHOD_OR_DATA">
                      {isZh ? '复用方法/数据 (Method/Data)' : 'Method / Dataset'}
                    </option>
                  </select>

                  <button
                    type="button"
                    onClick={() => handleRemoveInheritanceLink(link.id)}
                    className="sm:col-span-1 p-1 text-slate-400 hover:text-rose-500 justify-self-end"
                    title={isZh ? '删除关联' : 'Remove'}
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                  <input
                    type="text"
                    value={link.fromTerm || ''}
                    onChange={(e) =>
                      handleUpdateInheritanceLink(link.id, { fromTerm: e.target.value })
                    }
                    placeholder={isZh ? '源学期 (如 Spring 2026)' : 'From term (e.g. Spring 2026)'}
                    className="bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded-lg px-2 py-1 text-[11px]"
                  />
                  <input
                    type="text"
                    value={link.toTerm || ''}
                    onChange={(e) =>
                      handleUpdateInheritanceLink(link.id, { toTerm: e.target.value })
                    }
                    placeholder={isZh ? '承接学期 (如 Fall 2026)' : 'To term (e.g. Fall 2026)'}
                    className="bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded-lg px-2 py-1 text-[11px]"
                  />
                  <input
                    type="text"
                    value={link.note || ''}
                    onChange={(e) =>
                      handleUpdateInheritanceLink(link.id, { note: e.target.value })
                    }
                    placeholder={isZh ? '继承说明（选填）' : 'Lineage note (optional)'}
                    className="bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded-lg px-2 py-1 text-[11px]"
                  />
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    </>
  );
};
