import { parseMiniAppDocument, type MiniAppDocument } from './mini-app-api.ts';

type MiniAppAssets = { origin:string; runtimeUrl:string; styleUrl:string };
const escapeHtml = (value:string) => value.replace(/[&<>"']/g, character => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'})[character]!);

/**
 * srcdoc inherits the parent's CSP. Fixed external resources work with the
 * production script-src 'self', unlike nonce-only inline child scripts.
 * Vite supplies content-hashed asset URLs; the model never controls these URLs.
 */
export function miniAppSrcDoc(definition:MiniAppDocument,assets:MiniAppAssets):string {
  const doc=parseMiniAppDocument(definition);
  const origin=new URL(assets.origin);
  if(!['http:','https:'].includes(origin.protocol)||origin.origin!==assets.origin)throw new TypeError('Invalid Mini App asset origin');
  const resource=(value:string,extension:string)=>{
    const url=new URL(value,origin);
    if(url.origin!==origin.origin||url.username||url.password||url.hash||!url.pathname.endsWith(extension)||!/^\/(?:assets\/mini-app-runtime-[A-Za-z0-9_-]+|src\/study\/experience\/mini-app-runtime)\.(?:js|css)$/.test(url.pathname)||[...url.searchParams].some(([key,value])=>key==='no-inline'?value!=='':key==='t'?!/^\d+$/.test(value):true)||/[\s;'"<>]/.test(url.href))throw new TypeError('Invalid Mini App asset URL');
    return url.href;
  };
  const runtime=resource(assets.runtimeUrl,'.js'),style=resource(assets.styleUrl,'.css');
  // The opaque-origin frame allows only these exact fixed resources. There is
  // no fetch, image, worker, nested frame, form, or arbitrary script permission.
  const pathOnly=(url:string)=>{const value=new URL(url);value.search='';return value.href;};
  const csp=`default-src 'none'; script-src ${pathOnly(runtime)}; style-src ${pathOnly(style)}; connect-src 'none'; img-src 'none'; font-src 'none'; frame-src 'none'; child-src 'none'; object-src 'none'; worker-src 'none'; media-src 'none'; base-uri 'none'; form-action 'none'`;
  const data=escapeHtml(JSON.stringify(doc));
  return `<!doctype html><html lang="zh-CN"><head><meta http-equiv="Content-Security-Policy" content="${escapeHtml(csp)}"><meta charset="utf-8"><meta name="referrer" content="no-referrer"><meta name="viewport" content="width=device-width,initial-scale=1"><title>StudyC Mini App</title><link rel="stylesheet" href="${escapeHtml(style)}"><script defer src="${escapeHtml(runtime)}"></script></head><body><main id="app"></main><template id="mini-app-data">${data}</template></body></html>`;
}
