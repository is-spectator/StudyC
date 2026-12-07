import { NextRequest, NextResponse } from 'next/server';
import { configuredOrigin, readStudyCSession, SESSION_ID, studyCRequest } from '@/lib/studyc/server';

/** StudyC player deployment: no anonymous library, editing or generation endpoints. */
export async function middleware(request: NextRequest) {
  const path = request.nextUrl.pathname;
  if (path === '/api/health' || path === '/logo-horizontal.png' || path === '/openmaic-share-logo.png') return NextResponse.next();
  if (!path.startsWith('/api/') && !path.startsWith('/studyc/classroom/')) {
    return new NextResponse('Not found', { status: 404 });
  }
  if (!['GET', 'HEAD'].includes(request.method) && request.headers.get('origin') !== configuredOrigin('STUDYC_NATIVE_ORIGIN')) {
    return NextResponse.json({ error: 'Invalid origin' }, { status: 403 });
  }
  try {
    const account = await readStudyCSession(request.headers);
    if (!account) return NextResponse.json({ error: '请先登录 StudyC。' }, { status: 401 });
    if (path.startsWith('/api/')) {
      const readable = path === '/api/model-config' || path === '/api/agents' || path.startsWith('/api/agents/')
        || path.startsWith('/api/persistence/') || path.startsWith('/api/stage-meta/')
        || path.startsWith('/api/stages/') || path === '/api/agent/runtime'
        || path === '/api/sandbox/capabilities' || path === '/api/export-video/capability'
        || path === '/api/generate-classroom/capabilities' || path.startsWith('/api/access-code/');
      const writable = path === '/api/chat/pi' || path === '/api/chat/pi/whiteboard-visibility'
        || path === '/api/generate/tts' || path.startsWith('/api/persistence/runtime/');
      if (['GET', 'HEAD'].includes(request.method) ? !readable : !writable) {
        return NextResponse.json({ error: '本课堂为只读课程，不能修改课程内容。' }, { status: 403 });
      }
      // Original OpenMAIC document reads are capability-by-id. This deployment
      // additionally verifies the StudyC owner before any course-specific read.
      const match = path.match(/^\/api\/(?:stages|stage-meta|persistence\/documents)\/([^/]+)/);
      if (match) {
        const stageId = decodeURIComponent(match[1]);
        const id = stageId.startsWith('studyc-') ? stageId.slice(7) : '';
        if (!SESSION_ID.test(id)) return new NextResponse('Not found', { status: 404 });
        const allowed = await studyCRequest(request.headers, id, 'native-player');
        if (!allowed.ok) return new NextResponse('Not found', { status: 404 });
        await allowed.body?.cancel();
      }
    }
    return NextResponse.next();
  } catch {
    return NextResponse.json({ error: 'StudyC 账户服务暂时不可用，请重试。' }, { status: 503 });
  }
}
export const config = {
  matcher: ['/((?!_next/static|_next/image|favicon.ico|logos/|vendor/|avatars/|images/|fonts/|locales/).*)'],
};
