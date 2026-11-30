'use client';

import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { useLabFlow } from '@/context/LabFlowContext';
import { AccessRole } from '@/types';
import { deriveAccessRole } from '@/utils/rbac';
import { computeMemberWorkloadMap, findDuplicateMemberGroups } from '@/utils/memberWorkload';
import { MemberAvatar } from '@/components/MemberAvatar';
import { MemberProfileEditor } from '@/components/settings/MemberProfileEditor';
import { MemberInvitesPanel } from '@/components/settings/MemberInvitesPanel';
import {
  Briefcase,
  CheckCircle,
  Flame,
  GitMerge,
  KeyRound,
  Lock,
  MessageSquare,
  Pencil,
  Trash2,
  UserPlus,
  X,
} from 'lucide-react';

export const MembersTab: React.FC = () => {
  const {
    members,
    tasks,
    projects,
    directRequests,
    currentUserId,
    setCurrentUserId,
    addMember,
    updateMember,
    deleteMember,
    mergeDuplicateMember,
    effectiveIsAdmin,
    canManageLab,
    canEditMemberProfile,
    canAssignMemberRole,
    language,
    t,
    addToast,
  } = useLabFlow();

  const [editingMemberId, setEditingMemberId] = useState<string | null>(null);
  const [isAddingMember, setIsAddingMember] = useState<boolean>(false);
  const [addFormKey, setAddFormKey] = useState<number>(0);
  const [resetTarget, setResetTarget] = useState<{ id: string; name: string } | null>(null);
  const [resetPin, setResetPin] = useState('');
  const [resetError, setResetError] = useState('');
  const [isResettingPin, setIsResettingPin] = useState(false);

  const workloadMap = useMemo(
    () => computeMemberWorkloadMap(members, projects, tasks, directRequests),
    [members, projects, tasks, directRequests]
  );

  const duplicateGroups = useMemo(() => findDuplicateMemberGroups(members), [members]);

  // Login lockouts (server-only state). Managers see who is locked and can lift it.
  const [loginGuards, setLoginGuards] = useState<
    Record<string, { locked: boolean; failures: number; lockedUntil?: string }>
  >({});
  const isManager = canManageLab();
  const loadLoginGuards = useCallback(async () => {
    if (!isManager) return;
    try {
      const res = await fetch('/api/auth/member/lock', { cache: 'no-store' });
      if (!res.ok) return;
      const body = (await res.json()) as {
        guards?: Array<{ key: string; locked: boolean; failures: number; lockedUntil?: string }>;
      };
      setLoginGuards(Object.fromEntries((body.guards || []).map((guard) => [guard.key, guard])));
    } catch {}
  }, [isManager]);
  useEffect(() => {
    void loadLoginGuards();
  }, [loadLoginGuards]);

  const unlockMemberLogin = async (memberId: string, name: string) => {
    const res = await fetch('/api/auth/member/lock', {
      method: 'DELETE',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ memberId }),
    }).catch(() => null);
    if (res?.ok) {
      addToast(language === 'zh' ? '已解除登录锁定' : 'Login lock cleared', name, 'success');
      await loadLoginGuards();
    } else {
      addToast(language === 'zh' ? '解锁失败' : 'Unlock failed', '', 'error');
    }
  };

  const submitResetPin = async () => {
    if (!resetTarget || isResettingPin) return;
    const cleanPin = resetPin.trim();
    if (cleanPin.length < 4) {
      setResetError(
        language === 'zh' ? 'PIN 至少需要 4 位' : 'PIN must be at least 4 characters'
      );
      return;
    }
    setIsResettingPin(true);
    setResetError('');
    try {
      const res = await fetch('/api/auth/member/reset', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ memberId: resetTarget.id, newPin: cleanPin }),
      });
      const body = (await res.json().catch(() => ({}))) as { error?: string };
      if (!res.ok) {
        setResetError(
          body.error === 'MEMBER_NOT_FOUND'
            ? language === 'zh'
              ? '未找到该成员'
              : 'Member not found'
            : language === 'zh'
            ? '重置失败，请确认管理员已解锁'
            : 'Reset failed; make sure the admin session is unlocked'
        );
        return;
      }
      addToast(
        language === 'zh' ? '成员 PIN 已重置' : 'Member PIN reset',
        resetTarget.name,
        'success'
      );
      setResetTarget(null);
      setResetPin('');
      void loadLoginGuards();
    } catch {
      setResetError(
        language === 'zh' ? '无法连接服务器' : 'Could not reach the server'
      );
    } finally {
      setIsResettingPin(false);
    }
  };

  return (
    <div className="space-y-4 animate-in fade-in duration-150">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h3 className="text-xs font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400">
            {t.allMembers} ({members.length})
          </h3>
          <p className="text-xs text-slate-500 mt-0.5">{t.memberManagerDesc}</p>
        </div>

        <button
          type="button"
          onClick={() => {
            setEditingMemberId(null);
            setIsAddingMember((prev) => !prev);
          }}
          className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-semibold shadow-sm transition-colors"
        >
          {isAddingMember ? <X className="w-3.5 h-3.5" /> : <UserPlus className="w-3.5 h-3.5" />}
          <span>{isAddingMember ? t.cancel : t.addNewMember}</span>
        </button>
      </div>

      {effectiveIsAdmin && (
        <div className="p-2.5 rounded-xl bg-amber-500/10 border border-amber-500/30 text-[11px] text-amber-800 dark:text-amber-200 leading-relaxed">
          {language === 'zh'
            ? '👑 导师委派权限：可在下方将任意成员设为「🛡️ 系统管理员（学生协管）」，其权限仅次于导师、高于所有普通成员，协助日常管理及沟通协调。'
            : '👑 PI Delegation: Assign any lab member as "🛡️ System Admin" below to delegate coordination authority second only to the PI.'}
        </div>
      )}

      {isManager && <MemberInvitesPanel language={language} addToast={addToast} />}

      {effectiveIsAdmin && loginGuards.__admin__?.locked && (
        <div className="p-2.5 rounded-xl bg-rose-500/10 border border-rose-500/30 text-[11px] text-rose-800 dark:text-rose-200 flex items-center justify-between gap-2">
          <span>
            {language === 'zh'
              ? `管理员登录因连续输错已锁定至 ${loginGuards.__admin__.lockedUntil?.slice(11, 16)} UTC。`
              : `Admin sign-in is locked after repeated failures until ${loginGuards.__admin__.lockedUntil?.slice(11, 16)} UTC.`}
          </span>
          <button
            type="button"
            onClick={() => void unlockMemberLogin('__admin__', 'Admin')}
            className="px-2 py-0.5 rounded bg-rose-600 text-white font-semibold"
          >
            {language === 'zh' ? '解除' : 'Clear'}
          </button>
        </div>
      )}

      {effectiveIsAdmin && resetTarget && (
        <div className="p-3 rounded-xl bg-indigo-500/10 border border-indigo-500/30 space-y-2">
          <div className="text-xs font-semibold text-indigo-800 dark:text-indigo-200">
            {language === 'zh'
              ? `为 ${resetTarget.name} 重置 PIN`
              : `Reset PIN for ${resetTarget.name}`}
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <input
              type="password"
              value={resetPin}
              onChange={(event) => {
                setResetPin(event.target.value);
                setResetError('');
              }}
              placeholder={language === 'zh' ? '新 PIN（至少4位）' : 'New PIN (4+ chars)'}
              className="flex-1 min-w-[180px] bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-800 rounded-lg px-2.5 py-1.5 text-xs focus:outline-none focus:border-indigo-500"
            />
            <button
              type="button"
              onClick={() => void submitResetPin()}
              disabled={isResettingPin}
              className="px-3 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-500 disabled:opacity-50 text-white text-xs font-semibold"
            >
              {isResettingPin
                ? language === 'zh'
                  ? '保存中...'
                  : 'Saving...'
                : language === 'zh'
                ? '保存'
                : 'Save'}
            </button>
            <button
              type="button"
              onClick={() => {
                setResetTarget(null);
                setResetPin('');
                setResetError('');
              }}
              className="px-3 py-1.5 rounded-lg bg-slate-100 dark:bg-slate-800 text-xs font-semibold"
            >
              {language === 'zh' ? '取消' : 'Cancel'}
            </button>
          </div>
          {resetError && <div className="text-[11px] text-rose-600">{resetError}</div>}
        </div>
      )}

      {canManageLab() && duplicateGroups.length > 0 && (
        <div className="p-3 rounded-xl bg-amber-50/90 dark:bg-amber-950/30 border border-amber-300 dark:border-amber-700/60 space-y-2">
          <div className="flex items-center gap-1.5 text-xs font-bold text-amber-900 dark:text-amber-200">
            <GitMerge className="w-4 h-4 text-amber-600 dark:text-amber-400" />
            <span>
              {language === 'zh'
                ? `检测到 ${duplicateGroups.length} 组重名账户（可一键合并并自动迁移名下课题、任务与请求）：`
                : `${duplicateGroups.length} Duplicate Profile Group${
                    duplicateGroups.length > 1 ? 's' : ''
                  } Detected — Merge & Migrate Tasks:`}
            </span>
          </div>
          <div className="space-y-1.5">
            {duplicateGroups.map((group) => {
              const primary = group.members[0];
              const dupes = group.members.slice(1);
              return dupes.map((dup) => (
                <div
                  key={`${dup.id}->${primary.id}`}
                  className="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-white dark:bg-slate-900 border border-amber-200 dark:border-amber-800/50 px-2.5 py-1.5 text-[11px]"
                >
                  <div className="text-slate-700 dark:text-slate-200">
                    <span className="font-semibold">
                      {language === 'zh' ? dup.nameZh : dup.nameEn}
                    </span>{' '}
                    <span className="text-slate-400 font-mono">({dup.id})</span> →{' '}
                    <span className="font-semibold text-indigo-600 dark:text-indigo-300">
                      {language === 'zh' ? primary.nameZh : primary.nameEn}
                    </span>{' '}
                    <span className="text-slate-400 font-mono">({primary.id})</span>
                  </div>
                  <button
                    type="button"
                    onClick={() => mergeDuplicateMember(dup.id, primary.id)}
                    className="px-2.5 py-1 rounded-md bg-amber-600 hover:bg-amber-500 text-white font-semibold flex items-center gap-1"
                  >
                    <GitMerge className="w-3 h-3" />
                    <span>{language === 'zh' ? '合并保留主号' : 'Merge into Primary'}</span>
                  </button>
                </div>
              ));
            })}
          </div>
        </div>
      )}

      {isAddingMember && (
        <div className="p-4 rounded-xl bg-slate-50 dark:bg-slate-950/80 border border-indigo-500/40 space-y-3">
          <div className="font-bold text-xs text-slate-800 dark:text-slate-100 flex items-center gap-1.5">
            <UserPlus className="w-4 h-4 text-indigo-600 dark:text-indigo-400" />
            <span>{t.addNewMember}</span>
          </div>
          <MemberProfileEditor
            key={`new-member-${addFormKey}`}
            language={language}
            canEditAccessRole={canManageLab()}
            allowElevatedRoles={effectiveIsAdmin}
            submitLabel={language === 'zh' ? '录入课题组成员' : 'Add Member'}
            onCancel={() => setIsAddingMember(false)}
            onSave={(draft) => {
              const newId = `member-${Date.now()}`;
              addMember({
                id: newId,
                nameZh: draft.nameZh,
                nameEn: draft.nameEn,
                role: draft.role,
                accessRole: draft.accessRole,
                titleZh: draft.titleZh,
                titleEn: draft.titleEn,
                avatar: draft.avatar,
                email: draft.email || `${newId}@labflow.edu`,
              });
              setAddFormKey((k) => k + 1);
              setIsAddingMember(false);
            }}
          />
        </div>
      )}

      <div className="space-y-2 max-h-[340px] overflow-y-auto pr-1">
        {members.map((m) => {
          const isCurrent = currentUserId === m.id;
          const isEditing = editingMemberId === m.id;
          const memberRole = deriveAccessRole(m);
          const allowProfileEdit = canEditMemberProfile(m.id);
          const allowRoleSelect = canAssignMemberRole(m);
          const allowDelete =
            canManageLab() &&
            (effectiveIsAdmin || (memberRole !== 'ADMIN_PI' && memberRole !== 'SYS_ADMIN'));
          const displayName = language === 'zh' ? m.nameZh : m.nameEn;
          const displayTitle = language === 'zh' ? m.titleZh : m.titleEn;
          const load = workloadMap[m.id] || {
            activeProjects: 0,
            activeTasks: 0,
            blockedTasks: 0,
            openRequests: 0,
            completedTasks: 0,
          };

          return (
            <div
              key={m.id}
              className={`p-3 rounded-xl border text-xs transition-all space-y-3 ${
                isCurrent
                  ? 'bg-indigo-50/50 dark:bg-indigo-950/30 border-indigo-500/50 shadow-sm'
                  : 'bg-white dark:bg-slate-950 border-slate-200 dark:border-slate-800'
              }`}
            >
              <div className="flex flex-wrap items-center justify-between gap-2.5">
                <div className="flex items-center gap-2.5 min-w-0">
                  <MemberAvatar member={m} size="sm" />
                  <div className="flex flex-col min-w-0">
                    <div className="flex items-center gap-1.5 flex-wrap">
                      <span className="font-bold text-slate-900 dark:text-slate-100 truncate">
                        {displayName}
                      </span>
                      <span className="text-[10px] px-1.5 py-0.2 rounded bg-slate-100 dark:bg-slate-800 text-slate-500 dark:text-slate-400 font-mono">
                        [{m.role}]
                      </span>
                      {memberRole === 'SYS_ADMIN' && (
                        <span className="text-[10px] px-1.5 py-0.2 rounded bg-amber-500/15 text-amber-700 dark:text-amber-300 border border-amber-500/35 font-semibold">
                          🛡️ {language === 'zh' ? '系统管理员' : 'SysAdmin'}
                        </span>
                      )}
                      {loginGuards[m.id]?.locked && (
                        <button
                          type="button"
                          onClick={() => void unlockMemberLogin(m.id, displayName)}
                          disabled={!effectiveIsAdmin && (memberRole === 'ADMIN_PI' || memberRole === 'SYS_ADMIN')}
                          className="text-[10px] px-1.5 py-0.2 rounded bg-rose-500/15 text-rose-700 dark:text-rose-300 border border-rose-500/35 font-semibold flex items-center gap-0.5 disabled:cursor-not-allowed"
                          title={
                            language === 'zh'
                              ? `连续输错 PIN 已锁定至 ${loginGuards[m.id].lockedUntil?.slice(11, 16)} UTC，点击解除`
                              : `Locked after failed PINs until ${loginGuards[m.id].lockedUntil?.slice(11, 16)} UTC; click to unlock`
                          }
                        >
                          <Lock className="w-2.5 h-2.5" />
                          {language === 'zh' ? '已锁定 · 解除' : 'Locked · Unlock'}
                        </button>
                      )}
                      {!loginGuards[m.id]?.locked && (loginGuards[m.id]?.failures || 0) > 0 && (
                        <span className="text-[10px] px-1.5 py-0.2 rounded bg-amber-500/10 text-amber-700 dark:text-amber-300 font-medium">
                          {language === 'zh'
                            ? `近期 PIN 错误 ${loginGuards[m.id].failures} 次`
                            : `${loginGuards[m.id].failures} recent PIN failure(s)`}
                        </span>
                      )}
                      {isCurrent && (
                        <span className="text-[10px] px-1.5 py-0.2 rounded bg-indigo-500/20 text-indigo-700 dark:text-indigo-300 border border-indigo-500/40 font-semibold flex items-center gap-0.5">
                          <CheckCircle className="w-2.5 h-2.5" />
                          {language === 'zh' ? '我本人' : 'Active User'}
                        </span>
                      )}
                    </div>
                    <span className="text-[10px] text-slate-500 truncate">
                      {displayTitle} · {m.email}
                    </span>
                    <div className="flex items-center gap-1.5 flex-wrap mt-1">
                      <span className="inline-flex items-center gap-1 px-1.5 py-0.2 rounded bg-slate-100 dark:bg-slate-800 text-[10px] font-medium text-slate-600 dark:text-slate-300">
                        <Briefcase className="w-2.5 h-2.5 text-indigo-500" />
                        {load.projectCount} {language === 'zh' ? '课题' : 'proj'} ·{' '}
                        {load.taskCount} {language === 'zh' ? '活跃任务' : 'active'}
                      </span>
                      {load.blockedCount > 0 && (
                        <span className="inline-flex items-center gap-0.5 px-1.5 py-0.2 rounded bg-rose-500/12 border border-rose-500/30 text-[10px] font-semibold text-rose-700 dark:text-rose-300">
                          <Flame className="w-2.5 h-2.5" />
                          {load.blockedCount} {language === 'zh' ? '卡点' : 'blocked'}
                        </span>
                      )}
                      {load.openRequestsToMeCount > 0 && (
                        <span className="inline-flex items-center gap-0.5 px-1.5 py-0.2 rounded bg-amber-500/12 border border-amber-500/30 text-[10px] font-semibold text-amber-700 dark:text-amber-300">
                          <MessageSquare className="w-2.5 h-2.5" />
                          {load.openRequestsToMeCount} {language === 'zh' ? '待审' : 'open req'}
                        </span>
                      )}
                    </div>
                  </div>
                </div>

                <div className="flex items-center gap-1.5 shrink-0 flex-wrap">
                  {allowProfileEdit && (
                    <button
                      type="button"
                      onClick={() => {
                        setIsAddingMember(false);
                        setEditingMemberId(isEditing ? null : m.id);
                      }}
                      className={`flex items-center gap-1 px-2 py-1 rounded-lg border text-[11px] font-medium transition-colors ${
                        isEditing
                          ? 'bg-indigo-600 text-white border-indigo-600'
                          : 'bg-slate-50 dark:bg-slate-900 border-slate-200 dark:border-slate-800 text-slate-700 dark:text-slate-200 hover:border-indigo-500/50'
                      }`}
                      title={t.editProfile}
                    >
                      <Pencil className="w-3 h-3" />
                      <span>{isEditing ? t.cancel : t.editProfile}</span>
                    </button>
                  )}

                  <select
                    value={memberRole}
                    disabled={!allowRoleSelect}
                    onChange={(e) => updateMember(m.id, { accessRole: e.target.value as AccessRole })}
                    title={
                      !allowRoleSelect
                        ? language === 'zh'
                          ? '仅导师（解锁管理锁）可调整高阶权限或委派系统管理员'
                          : 'Requires unlocked PI to change this role'
                        : undefined
                    }
                    className="bg-slate-100 dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg px-2 py-1 text-[11px] text-slate-800 dark:text-slate-200 font-semibold focus:outline-none disabled:opacity-60 disabled:cursor-not-allowed"
                  >
                    <option value="ADMIN_PI" disabled={!effectiveIsAdmin}>
                      👑 {t.roleAdminPI}
                    </option>
                    <option value="SYS_ADMIN" disabled={!effectiveIsAdmin}>
                      🛡️ {t.roleSysAdmin}
                    </option>
                    <option value="PROJECT_LEAD">🔬 {t.roleProjectLead}</option>
                    <option value="STUDENT_RA">🧑‍💻 {t.roleStudentRA}</option>
                    <option value="AUDITOR_GUEST">👁️ {t.roleAuditorGuest}</option>
                  </select>

                  {!isCurrent && (
                    <button
                      type="button"
                      onClick={() => setCurrentUserId(m.id)}
                      className="px-2.5 py-1 rounded-lg bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 text-indigo-700 dark:text-indigo-300 text-[11px] font-medium transition-colors"
                    >
                      {t.setAsActiveUser}
                    </button>
                  )}

                  {effectiveIsAdmin && (
                    <button
                      type="button"
                      onClick={() => {
                        setResetTarget({ id: m.id, name: displayName });
                        setResetPin('');
                        setResetError('');
                      }}
                      className="p-1 rounded text-slate-400 hover:text-indigo-600 transition-colors"
                      title={language === 'zh' ? '重置成员 PIN' : 'Reset member PIN'}
                    >
                      <KeyRound className="w-3.5 h-3.5" />
                    </button>
                  )}

                  {allowDelete && (
                    <button
                      type="button"
                      onClick={() => {
                        if (
                          confirm(
                            language === 'zh' ? `确认移除 ${displayName} 吗？` : `Remove ${displayName}?`
                          )
                        ) {
                          deleteMember(m.id);
                        }
                      }}
                      className="p-1 rounded text-slate-400 hover:text-rose-600 transition-colors"
                      title={language === 'zh' ? '删除成员' : 'Delete Member'}
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  )}
                </div>
              </div>

              {isEditing && allowProfileEdit && (
                <div className="pt-3 border-t border-slate-200 dark:border-slate-800">
                  <MemberProfileEditor
                    key={m.id}
                    initialMember={m}
                    language={language}
                    canEditAccessRole={allowRoleSelect}
                    allowElevatedRoles={effectiveIsAdmin}
                    submitLabel={t.saveMemberChanges}
                    onCancel={() => setEditingMemberId(null)}
                    onSave={(draft) => {
                      updateMember(m.id, draft);
                      setEditingMemberId(null);
                    }}
                  />
                </div>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
};
