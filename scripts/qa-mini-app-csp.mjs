import http from 'node:http';
import {readFile,readdir} from 'node:fs/promises';
import {fileURLToPath} from 'node:url';
import {miniAppSrcDoc} from '../src/study/experience/mini-app-frame.ts';
// Run after npm run build; open the printed local URL and verify the five fixed blocks.
const repo=fileURLToPath(new URL('../',import.meta.url)).replace(/\/$/,'');
const names=await readdir(repo+'/dist/assets');
const runtime='/assets/'+names.find(x=>/^mini-app-runtime-.*\.js$/.test(x));
const style='/assets/'+names.find(x=>/^mini-app-runtime-.*\.css$/.test(x));
const quote='独立回忆后再查看资料，可以检查自己理解中的空白。';
const cite={sourceId:'s1',materialId:'a1111111-1111-4111-8111-111111111111',version:1,quote,start:0,end:quote.length,page:null};
const doc={schemaVersion:1,title:'CSP 隔离运行器回归',theme:'teal',font:'sans',blocks:[
{id:'b1',type:'text',heading:'知识解释',text:quote,citations:[cite]},
{id:'b2',type:'flipcard',heading:'翻面检查',front:'先做什么？',back:'先独立回忆。',citations:[cite]},
{id:'b3',type:'mcq',heading:'即时检查',prompt:'怎样检验理解？',options:['先回忆，再核对','只重复阅读'],answerIndex:0,explanation:quote,citations:[cite]},
{id:'b4',type:'checklist',heading:'复习清单',items:['独立回忆','核对遗漏'],citations:[cite]},
{id:'b5',type:'timer',heading:'留一点专注',minutes:1}
]};
const frame=miniAppSrcDoc(doc,{origin:'http://127.0.0.1:5182',runtimeUrl:runtime,styleUrl:style});
const attr=frame.replace(/[&<>"']/g,x=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'})[x]);
const deployment=await readFile(repo+'/deploy/render-config.py','utf8');
const policy=deployment.match(/add_header Content-Security-Policy \"([^\"]+)\"/)?.[1];
if(!policy)throw new Error('Deployment CSP was not found');
const page='<!doctype html><html lang="zh-CN"><meta charset="utf-8"><title>StudyC CSP 回归</title><body><h1>生产同等 CSP 的隔离运行验收</h1><p>此页是固定验证用例，不是模型生成结果。</p><iframe title="CSP 隔离运行器回归" sandbox="allow-scripts" width="900" height="1800" srcdoc="'+attr+'"></iframe></body></html>';
http.createServer(async(req,res)=>{try{
res.setHeader('Content-Security-Policy',policy);res.setHeader('X-Content-Type-Options','nosniff');res.setHeader('X-Frame-Options','DENY');res.setHeader('Referrer-Policy','no-referrer');
if(req.url==='/'){res.setHeader('Content-Type','text/html; charset=utf-8');res.end(page);return;}
if(req.url!==runtime&&req.url!==style){res.writeHead(404);res.end();return;}
res.setHeader('Content-Type',req.url===runtime?'text/javascript':'text/css');res.end(await readFile(repo+'/dist'+req.url));
}catch{res.writeHead(500);res.end();}}).listen(5182,'127.0.0.1',()=>console.log('CSP regression preview: http://127.0.0.1:5182/'));
