import { configureOwnerAuthentication } from '../registry';
import type { OwnerAuthMethod } from '../types';
import { readStudyCSession } from '@/lib/studyc/server';

export const studyCOwnerAuthMethod: OwnerAuthMethod = {
  name: 'studyc-cookie-session',
  async authenticate(request) {
    const session = await readStudyCSession(request.headers);
    if (!session) return { status: 'invalid' };
    return { status: 'authenticated', principal: {
      ownerId: session.userId, kind: 'user', roles: new Set<string>(),
      assurance: 'verified', channel: 'studyc',
    } };
  },
};

export function configureStudyCOwnerAuthentication(): void {
  configureOwnerAuthentication({ methods: [studyCOwnerAuthMethod], anonymousFallback: false });
}
