export type StudyRoute =
  | { kind: 'redirect'; path: string }
  | { kind: 'experience'; tool: 'highlight'|'reading'|'audio'|'video'|'assignment'|'recording'|'tutor'|'plugin'|'game'|'app'|'settings'|'qbank'; title: string; studySetId?: string }
  | { kind: 'home' }
  | { kind: 'sets' }
  | { kind: 'set'; studySetId: string }
  | { kind: 'materials'; studySetId: string }
  | { kind: 'material'; studySetId: string; materialId?: string }
  | { kind: 'chat'; studySetId: string; threadId?: string }
  | { kind: 'flashcards'; studySetId: string }
  | { kind: 'quizzes'; studySetId: string }
  | { kind: 'mistakes'; studySetId: string }
  | { kind: 'notes'; studySetId: string }
  | { kind: 'plans'; studySetId: string }
  | { kind: 'calendar' }
  | { kind: 'review-center' }
  | { kind: 'search' }
  | { kind: 'folders' }
  | { kind: 'trash' }
  | { kind: 'copy' }
  | { kind: 'import' }
  | { kind: 'local-data' }
  | { kind: 'unavailable'; title: string; studySetId?: string }
  | { kind: 'not-found' };

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const tools: Record<string, string> = {
  'study-plan': '学习计划', chat: '资料问答', flashcards: '闪卡', practice: '测验与考试',
  'tutor-me': '小C辅导', 'live-lecture': '学习录音', 'audio-recap-v2': '音频复习',
  'assignment-grader': '作业批改', explainers: '视频讲解', arcade: '互动练习', read: '阅读',
};
const experiences = {
  'tutor-me': ['tutor','小C辅导'], 'live-lecture': ['recording','课堂录音'],
  'audio-recap-v2': ['audio','音频回顾'], 'assignment-grader': ['assignment','作业批改'],
  explainers: ['video','视频讲解'], arcade: ['game','街机'], read: ['reading','阅读'],
  highlights: ['highlight','高亮'], plugins: ['plugin','教学插件'], apps: ['app','学习工具'],
} as const;

export function parseStudyRoute(value: string): StudyRoute {
  if (!value.startsWith('/') || value.startsWith('//') || /[\\\u0000-\u001f]/.test(value)) return { kind: 'not-found' };
  const path = value.split(/[?#]/, 1)[0].replace(/\/+$/, '') || '/';
  if (path === '/' || path === '/platform') return { kind: 'home' };
  if (path === '/platform/studysets'
    || path === '/platform/onboarding' || path.startsWith('/platform/onboarding/')
    || path === '/platform/studyset/main' || path.startsWith('/platform/studyset/main/')) return { kind: 'sets' };
  if (path === '/platform/import') return {kind:'import'};
  if (path === '/platform/copy') return {kind:'copy'};
  if (path === '/platform/trash') return {kind:'trash'};
  if (path === '/platform/folders') return {kind:'folders'};
  if (path === '/platform/search') return {kind:'search'};
  if (path === '/platform/calendar') return {kind:'calendar'};
  if (path === '/platform/review-center') return {kind:'review-center'};
  if (path === '/platform/local-data') return { kind: 'local-data' };
  if (path === '/platform/profile') return {kind:'redirect',path:'/platform/settings'};
  const global = ({ '/platform/qbank':['qbank','我的题库'], '/platform/apps':['app','学习工具'], '/platform/plugins':['plugin','教学插件'], '/platform/settings':['settings','设置'] } as const)[path];
  if (global) return {kind:'experience',tool:global[0],title:global[1]};
  const parts = path.split('/');
  if (parts[1] !== 'platform' || parts[2] !== 'studyset' || !uuid.test(parts[3] ?? '')) return { kind: 'not-found' };
  const studySetId = parts[3].toLowerCase();
  const root = studySetPath(studySetId), params = new URLSearchParams(value.split('?')[1]?.split('#')[0] ?? '');
  if (parts[4] === 'calendar' && parts.length === 5) return {kind:'redirect',path:'/platform/calendar'};
  if (parts[4] === 'flashcards' && parts.length === 6 && parts[5] === 'create') { params.set('flashcardView','create'); return {kind:'redirect',path:root+'/flashcards?'+params}; }
  if (parts[4] === 'flashcards' && parts.length === 7 && uuid.test(parts[5]) && ['view','edit','study'].includes(parts[6])) { params.set('flashcardDeck',parts[5].toLowerCase()); return {kind:'redirect',path:root+'/flashcards?'+params}; }
  if (parts[4] === 'practice' && parts.length === 7 && ['quiz','test'].includes(parts[5]) && parts[6] === 'create') { params.set('view','create'); return {kind:'redirect',path:root+'/practice?'+params}; }
  const experience = Object.hasOwn(experiences, parts[4]) ? experiences[parts[4] as keyof typeof experiences] : undefined;
  if (experience) {
    if(parts.length === 6 && parts[5] === 'create'){params.set('view','create');return {kind:'redirect',path:root+'/'+parts[4]+'?'+params};}
    if(parts.length === 6 && uuid.test(parts[5])){params.set('item',parts[5].toLowerCase());return {kind:'redirect',path:root+'/'+parts[4]+'?'+params};}
    if(parts.length === 7 && uuid.test(parts[5]) && ['view','edit','play','run'].includes(parts[6])){params.set('item',parts[5].toLowerCase());return {kind:'redirect',path:root+'/'+parts[4]+'?'+params};}
    return parts.length===5 ? {kind:'experience',tool:experience[0],title:experience[1],studySetId} : {kind:'not-found'};
  }
  if (parts.length === 4) return { kind: 'set', studySetId };
  if (parts.length === 5 && parts[4] === 'materials') return { kind: 'materials', studySetId };
  if ((parts.length === 6 || parts.length === 7 && parts[6] === 'note') && parts[4] === 'material') {
    if (parts[5] === 'new') return { kind: 'material', studySetId };
    if (uuid.test(parts[5])) return { kind: 'material', studySetId, materialId: parts[5].toLowerCase() };
  }
  if (parts[4] === 'chat') {
    if (parts.length === 5 || parts.length === 6 && parts[5] === 'new') return { kind: 'chat', studySetId };
    if (parts.length === 6 && uuid.test(parts[5])) return { kind: 'chat', studySetId, threadId: parts[5].toLowerCase() };
    return { kind: 'not-found' };
  }
  if (parts[4] === 'flashcards') return parts.length === 5 ? { kind: 'flashcards', studySetId } : { kind: 'not-found' };
  if (parts[4] === 'study-plan') return parts.length === 5 ? { kind: 'plans', studySetId } : { kind: 'not-found' };
  if (parts[4] === 'notes') return parts.length === 5 ? { kind: 'notes', studySetId } : { kind: 'not-found' };
  if (parts[4] === 'mistakes') return parts.length === 5 ? { kind: 'mistakes', studySetId } : { kind: 'not-found' };
  if (parts[4] === 'practice') return parts.length === 5 ? { kind: 'quizzes', studySetId } : { kind: 'not-found' };
  if (Object.hasOwn(tools, parts[4])) return { kind: 'unavailable', title: tools[parts[4]], studySetId };
  return { kind: 'not-found' };
}

function resourceId(value: string): string {
  if (!uuid.test(value)) throw new TypeError('Study resource ID must be a UUID');
  return value.toLowerCase();
}

export const studySetPath = (id: string) => `/platform/studyset/${resourceId(id)}`;
export const materialPath = (setId: string, materialId?: string) => `${studySetPath(setId)}/material/${materialId === undefined ? 'new' : resourceId(materialId)}`;
