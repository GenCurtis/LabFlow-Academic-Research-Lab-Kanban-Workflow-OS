import { getResolvedIntegrationSecrets } from '@/lib/integrationStore';
import { sendEmailDigestMessage, type ChannelDeliveryResult } from '@/lib/notificationDispatcher';
import { getSecurityContacts } from '@/lib/storeAuth';
import { isPlaceholderEmail } from '@/utils/notificationPayloads';

export function escapeHtml(raw: string): string {
  return raw
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/**
 * Emails the lab's PI / system admins about a security event. Falls back to the
 * configured digest recipients when no admin has a real address. Never throws:
 * an alert that cannot be delivered must not break the request that caused it
 * (the event is already in the audit log).
 */
export async function alertSecurityContacts(alert: {
  subject: string;
  lines: string[];
}): Promise<ChannelDeliveryResult & { recipients: number }> {
  try {
    const [contacts, secrets] = await Promise.all([
      getSecurityContacts(),
      getResolvedIntegrationSecrets(),
    ]);
    const adminEmails = contacts
      .map((contact) => contact.email)
      .filter((email) => email && !isPlaceholderEmail(email));
    const to = Array.from(
      new Set(adminEmails.length > 0 ? adminEmails : secrets.digestEmailTo)
    );
    const text = `${alert.lines.join('\n')}\n\n— LabFlow security`;
    const html = `<div style="font-family:system-ui,sans-serif;font-size:14px;line-height:1.5">${alert.lines
      .map((line) => `<p>${escapeHtml(line)}</p>`)
      .join('')}<p style="color:#64748b">— LabFlow security</p></div>`;
    const result = await sendEmailDigestMessage({
      to,
      subject: `[LabFlow] ${alert.subject}`,
      text,
      html,
      secrets,
    });
    return { ...result, recipients: to.length };
  } catch (error) {
    return {
      sent: false,
      error: error instanceof Error ? error.message : 'security alert failed',
      recipients: 0,
    };
  }
}
