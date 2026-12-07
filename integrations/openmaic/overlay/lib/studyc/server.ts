/** Server-only StudyC boundary. Only the configured origin receives credentials. */
export const SESSION_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export interface StudyCSession { userId: string; csrfToken: string }

export function configuredOrigin(name: 'STUDYC_API_ORIGIN' | 'STUDYC_WEB_ORIGIN' | 'STUDYC_NATIVE_ORIGIN'): string {
  const value = process.env[name];
  if (!value) throw new Error(`${name} must be configured`);
  const url = new URL(value);
  if (!['http:', 'https:'].includes(url.protocol) || url.origin !== value || url.username || url.password) {
    throw new Error(`${name} must be an HTTP origin without credentials or path`);
  }
  return value;
}

export async function readStudyCSession(headers: Headers): Promise<StudyCSession | null> {
  const cookie = headers.get('cookie');
  if (!cookie) return null;
  const response = await fetch(`${configuredOrigin('STUDYC_API_ORIGIN')}/v1/auth/web/session`, {
    headers: { cookie, accept: 'application/json' }, cache: 'no-store', redirect: 'error',
    signal: AbortSignal.timeout(10000),
  });
  if (response.status === 401 || response.status === 403) return null;
  if (!response.ok) throw new Error('StudyC account service is unavailable');
  const body = await response.json();
  if (!SESSION_ID.test(body?.userId ?? '') || !/^[A-Za-z0-9_-]{43}$/.test(body?.csrfToken ?? '')) {
    throw new Error('StudyC account response is invalid');
  }
  return { userId: body.userId, csrfToken: body.csrfToken };
}

export async function studyCRequest(headers: Headers, sessionId: string, suffix: string, body?: unknown): Promise<Response> {
  if (!SESSION_ID.test(sessionId) || !['native-player', 'native-context', 'native-exposure', 'native-practice'].includes(suffix)) {
    throw new Error('Invalid StudyC classroom endpoint');
  }
  const account = await readStudyCSession(headers);
  if (!account) return Response.json({ error: { message: '请先登录 StudyC。' } }, { status: 401 });
  return fetch(`${configuredOrigin('STUDYC_API_ORIGIN')}/v1/study/classroom-sessions/${sessionId}/${suffix}`, {
    method: body === undefined ? 'GET' : 'POST', cache: 'no-store', redirect: 'error',
    signal: AbortSignal.timeout(20000),
    headers: { cookie: headers.get('cookie')!, accept: 'application/json',
      'X-PlanPlan-Expected-User': account.userId,
      ...(body === undefined ? {} : { 'content-type': 'application/json',
        'X-CSRF-Token': account.csrfToken, origin: configuredOrigin('STUDYC_WEB_ORIGIN') }),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}
