'use client';

import React, { useMemo, useState } from 'react';
import { AlertCircle, Check, Eye, EyeOff, LayoutGrid, Mail, ShieldCheck, UserCheck, UserPlus } from 'lucide-react';
import { useLabFlow } from '@/context/LabFlowContext';
import type { LabMember, ViewMode } from '@/types';
import { getMemberDisplayName } from '@/utils/avatar';
import { findMatchingMembersByName } from '@/utils/memberWorkload';
import { MemberAvatar } from '@/components/MemberAvatar';
import {
  ALL_VIEW_MODES,
  DEFAULT_STUDENT_VIEWS,
  VIEW_META,
  sanitizePreferredViews,
} from '@/utils/viewPreferences';

/** Prefill returned by GET /api/auth/invite; never contains the token. */
export interface InvitePreview {
  email: string;
  nameZh: string;
  nameEn: string;
  role: LabMember['role'];
  expiresAt: string;
  invitedBy: string;
}

const ROLE_LABELS: Record<LabMember['role'], [string, string]> = {
  PI: ['导师 / PI', 'PI'],
  POSTDOC: ['博士后 / Postdoc', 'Postdoc'],
  SENIOR_PHD: ['高年级博士 / Lead', 'Senior PhD'],
  PHD_CANDIDATE: ['博士生 / PhD', 'PhD Candidate'],
  RA: ['硕士生 / 研究助理', 'Master / RA'],
  VISITING_SCHOLAR: ['访问学者 / Visiting', 'Visiting Scholar'],
};

const inputClass =
  'w-full rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm focus:outline-none focus:border-indigo-500';
const labelClass = 'block text-xs font-medium text-slate-600 dark:text-slate-300 mb-1';

export const InviteRegistrationForm: React.FC<{
  token: string;
  invite: InvitePreview;
  onRegistered: () => void;
  onSignInInstead: (memberId: string) => void;
}> = ({ token, invite, onRegistered, onSignInInstead }) => {
  const { members, registerNewMember, language } = useLabFlow();
  const isZh = language === 'zh';

  const [nameZh, setNameZh] = useState(invite.nameZh);
  const [nameEn, setNameEn] = useState(invite.nameEn);
  const [pin, setPin] = useState('');
  const [confirmPin, setConfirmPin] = useState('');
  const [showPin, setShowPin] = useState(false);
  const [preferredViews, setPreferredViews] = useState<ViewMode[]>(DEFAULT_STUDENT_VIEWS);
  const [defaultView, setDefaultView] = useState<ViewMode>(DEFAULT_STUDENT_VIEWS[0]);
  const [error, setError] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [confirmDifferentPerson, setConfirmDifferentPerson] = useState(false);

  const matchingExistingMembers = useMemo(() => {
    const primary = isZh ? nameZh || nameEn : nameEn || nameZh;
    return findMatchingMembersByName(members, primary, isZh ? nameEn : nameZh);
  }, [members, nameZh, nameEn, isZh]);

  const toggleView = (view: ViewMode) => {
    setPreferredViews((prev) => {
      if (prev.includes(view) && prev.length === 1) return prev;
      const next = sanitizePreferredViews(prev.includes(view) ? prev.filter((v) => v !== view) : [...prev, view]);
      if (!next.includes(defaultView)) setDefaultView(next[0]);
      return next;
    });
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    const trimmedZh = nameZh.trim();
    const trimmedEn = nameEn.trim();
    if (!trimmedZh && !trimmedEn) {
      setError(isZh ? '请输入你的姓名' : 'Please enter your full name');
      return;
    }
    if (matchingExistingMembers.length > 0 && !confirmDifferentPerson) {
      setError(
        isZh
          ? '检测到同名账户：如果那是你，请直接登录；确属同名不同人请勾选确认。'
          : 'An account with this name exists. Sign in if it is yours, or confirm you are a different person.'
      );
      return;
    }
    if (pin.trim().length < 4) {
      setError(isZh ? '请设置至少 4 位的个人密码 / PIN' : 'Please set a personal PIN of at least 4 characters');
      return;
    }
    if (pin.trim() !== confirmPin.trim()) {
      setError(isZh ? '两次输入的密码 / PIN 不一致' : 'PINs do not match');
      return;
    }
    const views = sanitizePreferredViews(preferredViews);
    setSubmitting(true);
    try {
      const member = await registerNewMember({
        inviteToken: token,
        nameZh: trimmedZh || trimmedEn,
        nameEn: trimmedEn || trimmedZh,
        pin: pin.trim(),
        preferredViews: views,
        defaultView: views.includes(defaultView) ? defaultView : views[0],
      });
      if (member) onRegistered();
      else setError(isZh ? '注册失败，请检查信息后重试' : 'Registration failed, please review and retry');
    } finally {
      setSubmitting(false);
    }
  };

  const expires = invite.expiresAt.slice(0, 16).replace('T', ' ');

  return (
    <form onSubmit={handleSubmit} className="p-6 space-y-4">
      <div className="rounded-xl bg-indigo-50/70 dark:bg-indigo-950/30 border border-indigo-200/80 dark:border-indigo-800/50 px-3.5 py-2.5 flex items-start gap-2.5 text-xs text-indigo-800 dark:text-indigo-200">
        <ShieldCheck className="w-4 h-4 shrink-0 mt-0.5 text-indigo-600 dark:text-indigo-400" />
        <span>
          {isZh
            ? `${invite.invitedBy} 邀请你加入。邮箱与角色由邀请确定；邀请将于 ${expires} UTC 失效。`
            : `${invite.invitedBy} invited you. Email and role come from the invite, which expires ${expires} UTC.`}
        </span>
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
        <div>
          <label className={labelClass}>{isZh ? '姓名 *' : 'Name (Chinese)'}</label>
          <input type="text" value={nameZh} onChange={(e) => setNameZh(e.target.value)} maxLength={80} className={inputClass} />
        </div>
        <div>
          <label className={labelClass}>{isZh ? '英文名 / 拼音' : 'Full Name *'}</label>
          <input type="text" value={nameEn} onChange={(e) => setNameEn(e.target.value)} maxLength={80} className={inputClass} />
        </div>
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950/60 px-3 py-2">
          <div className="text-slate-500 dark:text-slate-400 mb-0.5 flex items-center gap-1">
            <Mail className="w-3 h-3" />
            {isZh ? '邮箱' : 'Email'}
          </div>
          <div className="font-medium text-slate-800 dark:text-slate-100 break-all">{invite.email}</div>
        </div>
        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950/60 px-3 py-2">
          <div className="text-slate-500 dark:text-slate-400 mb-0.5">{isZh ? '身份角色' : 'Academic Role'}</div>
          <div className="font-medium text-slate-800 dark:text-slate-100">
            {ROLE_LABELS[invite.role]?.[isZh ? 0 : 1] || invite.role}
          </div>
        </div>
      </div>

      {matchingExistingMembers.length > 0 && (
        <div className="rounded-xl border border-amber-300 dark:border-amber-700/60 bg-amber-50/90 dark:bg-amber-950/35 p-3 space-y-2">
          <div className="flex items-start gap-2 text-xs text-amber-900 dark:text-amber-200 font-semibold">
            <AlertCircle className="w-4 h-4 shrink-0 mt-0.5 text-amber-600 dark:text-amber-400" />
            {isZh
              ? '系统中已存在同名账号。如果那是你，请直接登录：'
              : 'An existing profile matches this name. If it is yours, sign in instead:'}
          </div>
          {matchingExistingMembers.map((existing) => (
            <div
              key={existing.id}
              className="flex items-center justify-between gap-2 rounded-lg bg-white dark:bg-slate-900 border border-amber-200 dark:border-amber-800/50 px-2.5 py-1.5 text-xs"
            >
              <div className="flex items-center gap-2 min-w-0">
                <MemberAvatar member={existing} size="xs" />
                <span className="font-semibold text-slate-900 dark:text-slate-100 truncate">
                  {getMemberDisplayName(existing, language, existing.id)}
                </span>
              </div>
              <button
                type="button"
                onClick={() => onSignInInstead(existing.id)}
                className="px-2.5 py-1 rounded-md bg-indigo-600 hover:bg-indigo-500 text-white text-[11px] font-semibold shrink-0 flex items-center gap-1"
              >
                <UserCheck className="w-3 h-3" />
                {isZh ? '去登录' : 'Sign In'}
              </button>
            </div>
          ))}
          <label className="flex items-center gap-2 text-[11px] text-amber-800 dark:text-amber-300 cursor-pointer">
            <input
              type="checkbox"
              checked={confirmDifferentPerson}
              onChange={(e) => setConfirmDifferentPerson(e.target.checked)}
              className="rounded border-amber-400 text-indigo-600"
            />
            {isZh ? '我是另一位同名成员，确认注册新账号' : 'I am a different person with the same name'}
          </label>
        </div>
      )}

      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
        <div>
          <label className={labelClass}>
            {isZh ? '设置个人密码 / PIN *（至少 4 位）' : 'Personal PIN / Password * (4+ chars)'}
          </label>
          <div className="relative">
            <input
              type={showPin ? 'text' : 'password'}
              required
              minLength={4}
              value={pin}
              onChange={(e) => setPin(e.target.value)}
              autoComplete="new-password"
              className={`${inputClass} pr-9`}
            />
            <button
              type="button"
              onClick={() => setShowPin((v) => !v)}
              className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600 dark:hover:text-slate-200"
              tabIndex={-1}
            >
              {showPin ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
            </button>
          </div>
        </div>
        <div>
          <label className={labelClass}>{isZh ? '确认密码 / PIN *' : 'Confirm PIN *'}</label>
          <input
            type={showPin ? 'text' : 'password'}
            required
            minLength={4}
            value={confirmPin}
            onChange={(e) => setConfirmPin(e.target.value)}
            autoComplete="new-password"
            className={inputClass}
          />
        </div>
      </div>

      <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/60 p-3.5 space-y-2.5">
        <span className="text-xs font-semibold text-slate-700 dark:text-slate-200 flex items-center gap-1.5">
          <LayoutGrid className="w-3.5 h-3.5 text-indigo-600 dark:text-indigo-400" />
          {isZh ? '自定义保留的初始导航视图' : 'Customize Initial Views'}
        </span>
        <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
          {ALL_VIEW_MODES.map((view) => {
            const selected = preferredViews.includes(view);
            return (
              <button
                key={view}
                type="button"
                onClick={() => toggleView(view)}
                className={`flex items-center gap-1.5 px-2.5 py-2 rounded-lg border text-left text-xs transition-colors ${
                  selected
                    ? 'border-indigo-500/70 bg-indigo-50 dark:bg-indigo-950/40 text-indigo-800 dark:text-indigo-200 font-medium'
                    : 'border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 text-slate-600 dark:text-slate-400'
                }`}
              >
                <span
                  className={`w-4 h-4 rounded flex items-center justify-center shrink-0 border ${
                    selected ? 'bg-indigo-600 border-indigo-600 text-white' : 'border-slate-300 dark:border-slate-600'
                  }`}
                >
                  {selected && <Check className="w-3 h-3" />}
                </span>
                <span className="truncate">{isZh ? VIEW_META[view].labelZh : VIEW_META[view].labelEn}</span>
              </button>
            );
          })}
        </div>
        <div className="flex items-center justify-between gap-3 pt-1">
          <span className="text-xs text-slate-600 dark:text-slate-400">
            {isZh ? '登录后默认打开：' : 'Default landing view:'}
          </span>
          <select
            value={defaultView}
            onChange={(e) => setDefaultView(e.target.value as ViewMode)}
            className="rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-1 text-xs font-medium"
          >
            {preferredViews.map((v) => (
              <option key={v} value={v}>
                {isZh ? VIEW_META[v].labelZh : VIEW_META[v].labelEn}
              </option>
            ))}
          </select>
        </div>
      </div>

      {error && (
        <div className="flex items-center gap-2 rounded-xl bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-800/60 px-3 py-2 text-xs text-rose-700 dark:text-rose-300">
          <AlertCircle className="w-4 h-4 shrink-0" />
          <span>{error}</span>
        </div>
      )}

      <button
        type="submit"
        disabled={submitting}
        className="w-full py-2.5 rounded-xl bg-indigo-600 hover:bg-indigo-500 disabled:opacity-60 text-white font-semibold text-sm shadow-sm transition-colors flex items-center justify-center gap-2"
      >
        <UserPlus className="w-4 h-4" />
        {isZh ? '完成注册并进入个人工作台' : 'Finish Registration & Enter Workspace'}
      </button>
    </form>
  );
};
