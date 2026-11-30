'use client';

import React, { useEffect, useMemo, useState } from 'react';
import {
  FlaskConical,
  UserPlus,
  LogIn,
  Lock,
  Globe,
  AlertCircle,
  Eye,
  EyeOff,
  Mail,
} from 'lucide-react';
import { useLabFlow } from '@/context/LabFlowContext';
import { getMemberDisplayName } from '@/utils/avatar';
import { hasMemberPin } from '@/utils/pin';
import { InviteRegistrationForm, type InvitePreview } from '@/components/InviteRegistrationForm';

const INVITE_SESSION_KEY = 'labflow_invite_token';

/**
 * Picks the invite token out of `?invite=` and immediately removes it from the
 * address bar (and history), keeping it only in this tab's sessionStorage so a
 * reload still works. The receiver never has to see or type it.
 */
function takeInviteToken(): string {
  try {
    const url = new URL(window.location.href);
    const fromUrl = url.searchParams.get('invite');
    if (fromUrl) {
      sessionStorage.setItem(INVITE_SESSION_KEY, fromUrl);
      url.searchParams.delete('invite');
      window.history.replaceState(window.history.state, '', `${url.pathname}${url.search}${url.hash}`);
      return fromUrl;
    }
    return sessionStorage.getItem(INVITE_SESSION_KEY) || '';
  } catch {
    return '';
  }
}

function forgetInviteToken() {
  try {
    sessionStorage.removeItem(INVITE_SESSION_KEY);
  } catch {}
}

const INVITE_ERRORS: Record<string, [string, string]> = {
  INVITE_EXPIRED: ['这个邀请链接已过期，请联系管理员重新发送。', 'This invite has expired. Ask a lab admin to resend it.'],
  INVITE_USED: ['这个邀请链接已经用过了。如果是你注册的，请直接登录。', 'This invite was already used. If it was you, sign in below.'],
  INVITE_REVOKED: ['这个邀请已被撤销，请联系管理员。', 'This invite was revoked. Please contact a lab admin.'],
  INVITE_INVALID: ['邀请链接无效，请确认使用的是邮件里的完整链接。', 'This invite link is not valid. Use the full link from the email.'],
};

export const AccountGate: React.FC = () => {
  const { members, loginAsMember, language, setLanguage, t } = useLabFlow();

  const isZh = language === 'zh';
  const [mode, setMode] = useState<'register' | 'login'>('login');

  // --- Invite ---
  const [inviteToken, setInviteToken] = useState('');
  const [invite, setInvite] = useState<InvitePreview | null>(null);
  const [inviteError, setInviteError] = useState('');
  const [inviteLoading, setInviteLoading] = useState(false);

  useEffect(() => {
    const token = takeInviteToken();
    if (!token) return;
    setInviteToken(token);
    setMode('register');
    setInviteLoading(true);
    fetch('/api/auth/invite', { headers: { 'x-invite-token': token }, cache: 'no-store' })
      .then(async (res) => {
        const body = (await res.json().catch(() => ({}))) as { invite?: InvitePreview; error?: string };
        if (res.ok && body.invite) {
          setInvite(body.invite);
        } else {
          setInviteError(body.error || 'INVITE_INVALID');
          forgetInviteToken();
          setMode('login');
        }
      })
      .catch(() => setInviteError('NETWORK'))
      .finally(() => setInviteLoading(false));
  }, []);

  // --- Login Form State ---
  const defaultLoginId = useMemo(
    () => members.find((m) => m.role !== 'PI')?.id || members[0]?.id || '',
    [members]
  );
  const [selectedMemberId, setSelectedMemberId] = useState<string>(defaultLoginId);
  const [loginPin, setLoginPin] = useState('');
  const [showLoginPin, setShowLoginPin] = useState(false);
  const [loginError, setLoginError] = useState('');
  const [isSubmitting, setIsSubmitting] = useState(false);

  const selectedMember = useMemo(
    () => members.find((m) => m.id === selectedMemberId) || members[0] || null,
    [members, selectedMemberId]
  );

  const needsInitialPinBind =
    selectedMember && selectedMember.accessRole !== 'ADMIN_PI'
      ? !hasMemberPin(selectedMember)
      : false;

  const handleLoginSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedMember) return;
    setLoginError('');

    if (needsInitialPinBind) {
      setLoginError(
        isZh
          ? '该账号尚未激活。请让管理员在“设置 → 成员管理”中为其设置 PIN，然后再登录。'
          : 'This profile is not activated. Ask a lab admin to set its PIN in Settings → Members, then sign in.'
      );
      return;
    }

    if (!loginPin.trim()) {
      setLoginError(isZh ? '请输入你的个人密码 / PIN' : 'Please enter your PIN or password');
      return;
    }

    setIsSubmitting(true);
    try {
      const result = await loginAsMember(selectedMember.id, loginPin.trim());
      if (!result.ok) {
        setLoginError(
          result.error || (isZh ? '密码或 PIN 不正确' : 'Incorrect PIN or password')
        );
      }
    } finally {
      setIsSubmitting(false);
    }
  };

  const inviteMessage = inviteError
    ? INVITE_ERRORS[inviteError]?.[isZh ? 0 : 1] ||
      (isZh ? '无法读取邀请，请稍后重试。' : 'Could not load the invite. Please retry.')
    : '';

  return (
    <div className="min-h-screen flex flex-col items-center justify-center bg-slate-50 dark:bg-slate-950 px-4 py-8 text-slate-900 dark:text-slate-100">
      <div className="w-full max-w-lg rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 shadow-xl overflow-hidden">
        {/* Top Brand Header */}
        <div className="px-6 pt-6 pb-5 border-b border-slate-200 dark:border-slate-800 flex items-start justify-between gap-4">
          <div className="flex items-center gap-3">
            <div className="flex items-center justify-center w-11 h-11 rounded-xl bg-indigo-600 shadow-sm text-white shrink-0">
              <FlaskConical className="w-5 h-5" />
            </div>
            <div className="flex flex-col items-start">
              <span className="font-bold text-xl tracking-tight text-slate-900 dark:text-slate-100 leading-tight">
                Lab<span className="text-indigo-600 dark:text-indigo-400 font-extrabold">Flow</span>
              </span>
              <span className="text-xs font-medium text-slate-500 dark:text-slate-400 tracking-wide mt-0.5">
                {t.labTitle}
              </span>
            </div>
          </div>

          <button
            type="button"
            onClick={() => setLanguage(isZh ? 'en' : 'zh')}
            className="flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-medium text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors"
            title={isZh ? 'Switch to English' : '切换为中文'}
          >
            <Globe className="w-3.5 h-3.5" />
            {isZh ? 'EN' : '中文'}
          </button>
        </div>

        {/* Mode Switcher: registration exists only for a valid invite */}
        {invite && (
          <div className="px-6 pt-4">
            <div className="grid grid-cols-2 p-1 rounded-xl bg-slate-100 dark:bg-slate-800/80 border border-slate-200 dark:border-slate-800">
              {(['register', 'login'] as const).map((tab) => (
                <button
                  key={tab}
                  type="button"
                  onClick={() => {
                    setMode(tab);
                    setLoginError('');
                  }}
                  className={`flex items-center justify-center gap-2 py-2 rounded-lg text-xs font-semibold transition-all ${
                    mode === tab
                      ? 'bg-white dark:bg-slate-900 text-indigo-600 dark:text-indigo-400 shadow-sm'
                      : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
                  }`}
                >
                  {tab === 'register' ? <UserPlus className="w-3.5 h-3.5" /> : <LogIn className="w-3.5 h-3.5" />}
                  {tab === 'register'
                    ? isZh ? '接受邀请并注册' : 'Accept Invite'
                    : isZh ? '已有账户登录' : 'Sign In'}
                </button>
              ))}
            </div>
          </div>
        )}

        {mode === 'register' && invite ? (
          <InviteRegistrationForm
            token={inviteToken}
            invite={invite}
            onRegistered={forgetInviteToken}
            onSignInInstead={(memberId) => {
              setSelectedMemberId(memberId);
              setMode('login');
            }}
          />
        ) : mode === 'register' && inviteLoading ? (
          <div className="p-6 text-sm text-slate-500 dark:text-slate-400">
            {isZh ? '正在读取邀请…' : 'Loading your invite…'}
          </div>
        ) : (
          /* Sign In Form */
          <form onSubmit={handleLoginSubmit} className="p-6 space-y-4">
            {inviteMessage && (
              <div className="flex items-start gap-2 rounded-xl bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-800/50 px-3 py-2 text-xs text-amber-800 dark:text-amber-200">
                <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
                <span>{inviteMessage}</span>
              </div>
            )}
            <div>
              <label className="block text-xs font-medium text-slate-600 dark:text-slate-300 mb-1.5">
                {isZh ? '选择你的账户' : 'Select Your Account'}
              </label>
              <select
                value={selectedMember?.id || ''}
                onChange={(e) => {
                  setSelectedMemberId(e.target.value);
                  setLoginError('');
                  setLoginPin('');
                }}
                className="w-full rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2.5 text-sm focus:outline-none focus:border-indigo-500"
              >
                {members.map((m) => (
                  <option key={m.id} value={m.id}>
                    {getMemberDisplayName(m, language, m.id)}
                  </option>
                ))}
              </select>
            </div>

            {selectedMember && needsInitialPinBind && (
              <div className="rounded-xl border border-amber-200 dark:border-amber-800/50 bg-amber-50/60 dark:bg-amber-950/30 p-3.5">
                <p className="text-xs text-amber-800 dark:text-amber-200 leading-relaxed">
                  {isZh
                    ? '该账户尚未激活。请让管理员在「设置 → 成员管理」中为其设置 PIN，然后再登录。'
                    : 'This profile is not activated. Ask a lab admin to set its PIN in Settings → Members, then sign in.'}
                </p>
              </div>
            )}

            <div>
              <label className="block text-xs font-medium text-slate-600 dark:text-slate-300 mb-1.5">
                {selectedMember?.accessRole === 'ADMIN_PI'
                  ? isZh
                    ? '输入 PI 管理员密码'
                    : 'Enter Admin PI Password'
                  : isZh
                    ? '输入个人密码 / PIN'
                    : 'Enter Personal PIN / Password'}
              </label>
              <div className="relative">
                <Lock className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  type={showLoginPin ? 'text' : 'password'}
                  value={loginPin}
                  onChange={(e) => setLoginPin(e.target.value)}
                  placeholder={
                    selectedMember?.accessRole === 'ADMIN_PI'
                      ? isZh
                        ? '管理员密码'
                        : 'Admin password'
                      : isZh
                        ? '输入你注册时设置的 PIN'
                        : 'Enter your personal PIN'
                  }
                  className="w-full rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 pl-9 pr-9 py-2.5 text-sm focus:outline-none focus:border-indigo-500"
                />
                <button
                  type="button"
                  onClick={() => setShowLoginPin((v) => !v)}
                  className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600 dark:hover:text-slate-200"
                  tabIndex={-1}
                >
                  {showLoginPin ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                </button>
              </div>
            </div>

            {loginError && (
              <div className="flex items-center gap-2 rounded-xl bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-800/60 px-3 py-2 text-xs text-rose-700 dark:text-rose-300">
                <AlertCircle className="w-4 h-4 shrink-0" />
                <span>{loginError}</span>
              </div>
            )}

            <button
              type="submit"
              disabled={isSubmitting || !selectedMember}
              className="w-full py-2.5 rounded-xl bg-indigo-600 hover:bg-indigo-500 disabled:opacity-60 text-white font-semibold text-sm shadow-sm transition-colors flex items-center justify-center gap-2"
            >
              <LogIn className="w-4 h-4" />
              {isSubmitting
                ? isZh
                  ? '验证中...'
                  : 'Verifying...'
                : isZh
                  ? '登录工作台'
                  : 'Sign In'}
            </button>

            {!invite && (
              <p className="flex items-start gap-1.5 text-[11px] text-slate-500 dark:text-slate-400">
                <Mail className="w-3.5 h-3.5 shrink-0 mt-0.5" />
                {isZh
                  ? '新成员需要由实验室管理员在「设置 → 成员管理」中发送邀请邮件，通过邮件里的链接注册。'
                  : 'New members register through an invite email sent by a lab admin from Settings → Members.'}
              </p>
            )}
          </form>
        )}
      </div>
    </div>
  );
};
