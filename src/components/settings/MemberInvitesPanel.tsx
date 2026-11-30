'use client';

import React, { useCallback, useEffect, useState } from 'react';
import { Copy, Mail, RefreshCw, Send, XCircle } from 'lucide-react';
import type { LabMember, Language } from '@/types';

interface InviteSummary {
  id: string;
  email: string;
  nameZh: string;
  nameEn: string;
  role: LabMember['role'];
  status: 'PENDING' | 'USED' | 'EXPIRED' | 'REVOKED';
  createdByName: string;
  expiresAt: string;
  deliveredBy?: 'email' | 'manual';
}

interface Delivery {
  delivered: boolean;
  link?: string;
  reason?: string;
}

const ROLE_OPTIONS: Array<{ id: LabMember['role']; zh: string; en: string }> = [
  { id: 'PHD_CANDIDATE', zh: '博士生', en: 'PhD Candidate' },
  { id: 'RA', zh: '硕士生 / 研究助理', en: 'Master / RA' },
  { id: 'SENIOR_PHD', zh: '高年级博士', en: 'Senior PhD' },
  { id: 'POSTDOC', zh: '博士后', en: 'Postdoc' },
  { id: 'VISITING_SCHOLAR', zh: '访问学者（只读访客）', en: 'Visiting Scholar (guest)' },
];

const STATUS_LABEL: Record<InviteSummary['status'], [string, string, string]> = {
  PENDING: ['待接受', 'Pending', 'text-indigo-700 dark:text-indigo-300 bg-indigo-500/10'],
  USED: ['已注册', 'Registered', 'text-emerald-700 dark:text-emerald-300 bg-emerald-500/10'],
  EXPIRED: ['已过期', 'Expired', 'text-slate-500 bg-slate-500/10'],
  REVOKED: ['已撤销', 'Revoked', 'text-slate-500 bg-slate-500/10'],
};

const ERRORS: Record<string, [string, string]> = {
  INVALID_EMAIL: ['邮箱格式不正确', 'Invalid email address'],
  EMAIL_ALREADY_EXISTS: ['该邮箱已是成员', 'That email already belongs to a member'],
  INVALID_ROLE: ['不支持的角色', 'Unsupported role'],
  NAME_TOO_LONG: ['姓名过长', 'Name is too long'],
  INVITE_USED: ['邀请已被使用', 'Invite already used'],
};

const fieldClass =
  'bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-800 rounded-lg px-2.5 py-1.5 text-xs focus:outline-none focus:border-indigo-500';

/**
 * Lab managers issue registration invites here. The server emails the link;
 * when email is not configured, the link is shown once so it can be forwarded.
 */
export const MemberInvitesPanel: React.FC<{
  language: Language;
  addToast: (title: string, message: string, type?: 'success' | 'error' | 'info' | 'warning') => void;
}> = ({ language, addToast }) => {
  const isZh = language === 'zh';
  const [invites, setInvites] = useState<InviteSummary[]>([]);
  const [email, setEmail] = useState('');
  const [nameZh, setNameZh] = useState('');
  const [nameEn, setNameEn] = useState('');
  const [role, setRole] = useState<LabMember['role']>('PHD_CANDIDATE');
  const [days, setDays] = useState(7);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [manualLink, setManualLink] = useState<{ email: string; link: string; reason?: string } | null>(null);

  const load = useCallback(async () => {
    try {
      const res = await fetch('/api/auth/invites', { cache: 'no-store' });
      if (!res.ok) return;
      const body = (await res.json()) as { invites?: InviteSummary[] };
      setInvites(body.invites || []);
    } catch {}
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const handleDelivery = (target: string, delivery?: Delivery) => {
    if (delivery?.delivered) {
      setManualLink(null);
      addToast(isZh ? '邀请邮件已发送' : 'Invite email sent', target, 'success');
    } else if (delivery?.link) {
      setManualLink({ email: target, link: delivery.link, reason: delivery.reason });
      addToast(
        isZh ? '邮件未发送，请手动转发邀请链接' : 'Email not sent; forward the link manually',
        delivery.reason || '',
        'warning'
      );
    }
  };

  const call = async (method: 'POST' | 'PUT' | 'DELETE', payload: object) => {
    setBusy(true);
    setError('');
    try {
      const res = await fetch('/api/auth/invites', {
        method,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const body = (await res.json().catch(() => ({}))) as {
        error?: string;
        invite?: InviteSummary;
        delivery?: Delivery;
      };
      if (!res.ok) {
        const mapped = ERRORS[body.error || ''];
        setError(mapped ? mapped[isZh ? 0 : 1] : body.error || `HTTP ${res.status}`);
        return null;
      }
      await load();
      return body;
    } catch {
      setError(isZh ? '无法连接服务器' : 'Could not reach the server');
      return null;
    } finally {
      setBusy(false);
    }
  };

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    const body = await call('POST', { email, nameZh, nameEn, role, expiresInDays: days });
    if (body?.invite) {
      handleDelivery(body.invite.email, body.delivery);
      setEmail('');
      setNameZh('');
      setNameEn('');
    }
  };

  return (
    <div className="p-3 rounded-xl bg-slate-50 dark:bg-slate-950/80 border border-slate-200 dark:border-slate-800 space-y-3">
      <div className="flex items-center gap-1.5 text-xs font-bold text-slate-800 dark:text-slate-100">
        <Mail className="w-4 h-4 text-indigo-600 dark:text-indigo-400" />
        {isZh ? '邀请新成员（注册仅限邀请）' : 'Invite Members (registration is invite-only)'}
      </div>

      <form onSubmit={submit} className="grid grid-cols-1 sm:grid-cols-2 gap-2">
        <input
          type="email"
          required
          value={email}
          onChange={(e) => setEmail(e.target.value)}
          placeholder={isZh ? '受邀人邮箱 *' : 'Invitee email *'}
          className={`${fieldClass} sm:col-span-2`}
        />
        <input value={nameZh} onChange={(e) => setNameZh(e.target.value)} maxLength={80} placeholder={isZh ? '中文姓名（预填）' : 'Chinese name (prefill)'} className={fieldClass} />
        <input value={nameEn} onChange={(e) => setNameEn(e.target.value)} maxLength={80} placeholder={isZh ? '英文名（预填）' : 'English name (prefill)'} className={fieldClass} />
        <select value={role} onChange={(e) => setRole(e.target.value as LabMember['role'])} className={fieldClass}>
          {ROLE_OPTIONS.map((option) => (
            <option key={option.id} value={option.id}>
              {isZh ? option.zh : option.en}
            </option>
          ))}
        </select>
        <div className="flex items-center gap-2">
          <select value={days} onChange={(e) => setDays(Number(e.target.value))} className={`${fieldClass} flex-1`}>
            {[1, 3, 7, 14, 30].map((d) => (
              <option key={d} value={d}>
                {isZh ? `${d} 天内有效` : `Valid ${d} day${d > 1 ? 's' : ''}`}
              </option>
            ))}
          </select>
          <button
            type="submit"
            disabled={busy}
            className="flex items-center gap-1 px-3 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-500 disabled:opacity-50 text-white text-xs font-semibold"
          >
            <Send className="w-3 h-3" />
            {isZh ? '发送邀请' : 'Send'}
          </button>
        </div>
      </form>

      {error && <div className="text-[11px] text-rose-600">{error}</div>}

      {manualLink && (
        <div className="p-2.5 rounded-lg bg-amber-500/10 border border-amber-500/30 space-y-1.5 text-[11px] text-amber-900 dark:text-amber-200">
          <div>
            {isZh
              ? `邮件未能发送（${manualLink.reason || '未配置邮件'}）。请通过可信渠道把下面的一次性链接发给 ${manualLink.email}；关闭后不再显示。`
              : `Email was not sent (${manualLink.reason || 'no mail transport'}). Send this one-time link to ${manualLink.email} over a trusted channel; it will not be shown again.`}
          </div>
          <div className="flex items-center gap-2">
            <code className="flex-1 truncate bg-white dark:bg-slate-900 rounded px-2 py-1 font-mono">{manualLink.link}</code>
            <button
              type="button"
              onClick={() => {
                void navigator.clipboard?.writeText(manualLink.link);
                addToast(isZh ? '链接已复制' : 'Link copied', '', 'success');
              }}
              className="p-1.5 rounded bg-amber-600 hover:bg-amber-500 text-white"
              title={isZh ? '复制' : 'Copy'}
            >
              <Copy className="w-3 h-3" />
            </button>
            <button type="button" onClick={() => setManualLink(null)} className="p-1.5 rounded text-amber-700" title={isZh ? '关闭' : 'Dismiss'}>
              <XCircle className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>
      )}

      {invites.length > 0 && (
        <div className="space-y-1 max-h-[180px] overflow-y-auto pr-1">
          {invites.map((invite) => {
            const [zhLabel, enLabel, tone] = STATUS_LABEL[invite.status];
            const canAct = invite.status !== 'USED';
            return (
              <div
                key={invite.id}
                className="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 px-2.5 py-1.5 text-[11px]"
              >
                <div className="min-w-0">
                  <span className="font-semibold text-slate-800 dark:text-slate-100">
                    {(isZh ? invite.nameZh : invite.nameEn) || invite.email}
                  </span>{' '}
                  <span className="text-slate-500">{invite.email}</span>
                  <span className={`ml-1.5 px-1.5 py-0.5 rounded font-semibold ${tone}`}>{isZh ? zhLabel : enLabel}</span>
                  {invite.status === 'PENDING' && (
                    <span className="ml-1.5 text-slate-400">
                      {isZh ? '至' : 'until'} {invite.expiresAt.slice(0, 10)}
                      {invite.deliveredBy === 'manual' ? (isZh ? ' · 手动转发' : ' · manual') : ''}
                    </span>
                  )}
                </div>
                {canAct && (
                  <div className="flex items-center gap-1">
                    <button
                      type="button"
                      disabled={busy}
                      onClick={async () => {
                        const body = await call('PUT', { id: invite.id, expiresInDays: days });
                        if (body?.invite) handleDelivery(body.invite.email, body.delivery);
                      }}
                      className="flex items-center gap-1 px-2 py-0.5 rounded bg-slate-100 dark:bg-slate-800 text-indigo-700 dark:text-indigo-300 font-medium"
                      title={isZh ? '生成新链接并重新发送（旧链接失效）' : 'New link and resend (old link stops working)'}
                    >
                      <RefreshCw className="w-3 h-3" />
                      {isZh ? '重发' : 'Resend'}
                    </button>
                    {invite.status === 'PENDING' && (
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => {
                          if (confirm(isZh ? `撤销给 ${invite.email} 的邀请？` : `Revoke the invite for ${invite.email}?`)) {
                            void call('DELETE', { id: invite.id });
                          }
                        }}
                        className="px-2 py-0.5 rounded text-rose-600 hover:bg-rose-500/10 font-medium"
                      >
                        {isZh ? '撤销' : 'Revoke'}
                      </button>
                    )}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
};
