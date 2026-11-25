import type { MaterialSummary } from '../api';
import type { StudyRoute } from '../routes';
import { HighlightsPage, ReadingPage, SettingsPage } from './WorkspacePages';
import QuestionBank from './QuestionBank';
import MediaPages from './MediaPages';
import InteractivePages from './InteractivePages';

type Tool=Extract<StudyRoute,{kind:'experience'}>['tool'];
export default function ExperienceWorkspace({tool,studySetId,materials,path,onNavigate}:{tool:Tool;studySetId?:string;materials:MaterialSummary[];path:string;onNavigate:(path:string)=>boolean}) {
  if(tool==='settings')return <SettingsPage onNavigate={onNavigate}/>;
  if(tool==='qbank')return <QuestionBank onNavigate={onNavigate}/>;
  if(tool==='app'||tool==='plugin'||tool==='game'||tool==='tutor')return <InteractivePages kind={tool} studySetId={studySetId} materials={materials} path={path} onNavigate={onNavigate}/>;
  if(!studySetId)return <div className="cloud-page">请先打开一个学习集。</div>;
  if(tool==='reading')return <ReadingPage studySetId={studySetId} materials={materials} path={path} onNavigate={onNavigate}/>;
  if(tool==='highlight')return <HighlightsPage studySetId={studySetId} materials={materials} path={path} onNavigate={onNavigate}/>;
  return <MediaPages kind={tool} studySetId={studySetId} materials={materials} path={path} onNavigate={onNavigate}/>;
}
