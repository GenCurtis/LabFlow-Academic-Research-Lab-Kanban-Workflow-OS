import type { NextRequest } from 'next/server';
import type { LabMember } from '@/types';
import { ADMIN_COOKIE_NAME, MEMBER_COOKIE_NAME } from '@/lib/auth';
import {
  getMemberBySession,
  isAdminSessionValid,
} from '@/lib/store';

export interface RequestActor {
  member: LabMember | null;
  isAdmin: boolean;
}

/**
 * Resolves the caller from the signed admin and member cookies. The member
 * token is only an identity hint; the current member record (and therefore the
 * current role) is re-read from the store on every request.
 */
export async function getRequestActor(req: NextRequest): Promise<RequestActor> {
  const adminToken = req.cookies.get(ADMIN_COOKIE_NAME)?.value;
  const memberToken = req.cookies.get(MEMBER_COOKIE_NAME)?.value;
  const [isAdmin, member] = await Promise.all([
    isAdminSessionValid(adminToken),
    getMemberBySession(memberToken),
  ]);
  return { member, isAdmin };
}
