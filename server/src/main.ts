import {MaterialIndexService,startMaterialIndexer,materialIndexEnabled} from './services/material-index.js';
import { startKnowledgeEvidenceWorker } from './services/knowledge-evaluations.js';
import { backfillMistakes } from './services/mistakes.js';
import { serve } from '@hono/node-server';
import { createApp } from './api/app.js';
import { openDb } from './db/db.js';
import { checkMigrations, migrate } from './db/migrations.js';
import { runtimeConfig } from './runtime/config.js';
import { FILE_ORPHAN_GRACE_MS, reconcileStoredFiles, resolveFileRoot } from './services/study-files.js';
import { startGenerationWorker } from './generation/worker.js';
import { generationProviderFromEnv } from './runtime/generation-config.js';
import { generationPolicyFromEnv } from './runtime/generation-policy.js';
import { GenerationCallLedger, callBudgetFromEnv } from './generation/call-ledger.js';
import { createGenerationRuntime,startConfiguredLettaGateway } from './runtime/generation-runtime.js';

async function main() {
  const command = process.argv[2] ?? 'serve';
  if (!['serve', 'serve-inference', 'check', 'migrate', 'backfill-mistakes','index-materials'].includes(command) || process.argv.length > 3) throw new Error('Invalid command');
  const config = runtimeConfig();
  const indexingEnabled=materialIndexEnabled();
  // Migrations need database-owner access, not access to the model credential.
  const configuredProvider = ['migrate','backfill-mistakes','index-materials'].includes(command) ? null : generationProviderFromEnv();
  const generationPolicy = generationPolicyFromEnv();
  const fileRoot = resolveFileRoot(process.env.STUDYC_FILE_ROOT ?? '');
  const db = await openDb(config.databaseUrl, { ssl: config.ssl, migrations: 'none',
    onPoolError: () => console.error(JSON.stringify({ event: 'database_connection_failed' })) });
  try {
    if (command === 'migrate') await migrate(db);
    await checkMigrations(db);
    const callLedger = new GenerationCallLedger(db, callBudgetFromEnv());
    if(command==='serve-inference'){
      const gateway=await startConfiguredLettaGateway(db,callLedger);let closing=false;
      for(const signal of ['SIGINT','SIGTERM'] as const)process.once(signal,()=>{if(closing)return;closing=true;const timeout=setTimeout(()=>process.exit(1),10000).unref();void gateway.close().then(()=>db.close()).then(()=>{clearTimeout(timeout);process.exit(0)}).catch(()=>process.exit(1))});
      console.log(JSON.stringify({event:'inference_gateway_started',service:'studyc'}));return;
    }
    if(command==='index-materials'){const indexer=new MaterialIndexService(db);let indexed=0,failed=0;for(let n=0;n<100;n++){const batch=await indexer.indexPending(100);indexed+=batch.indexed;failed+=batch.failed;if(batch.scanned===0)break}const [pending]=await db.query<{count:string}>("SELECT count(*) AS count FROM study_material_indexes i JOIN users u ON u.id=i.user_id WHERE i.status='queued' AND u.deleted_at IS NULL AND NOT EXISTS(SELECT 1 FROM study_set_lifecycle l WHERE l.study_set_id=i.study_set_id AND l.user_id=i.user_id AND l.deleted_at IS NOT NULL)");console.log(JSON.stringify({event:'material_indexes_built',indexed,failed,pending:Number(pending?.count??0)}));}
    if (command === 'backfill-mistakes') { const result = await backfillMistakes(db); console.log(JSON.stringify({event:'mistakes_backfilled',...result})); }
    if(['migrate','backfill-mistakes','index-materials'].includes(command)){
      await db.close();console.log(JSON.stringify({ok:true,command,service:'studyc',release:config.releaseId}));return;
    }
    const generation=await createGenerationRuntime(db,configuredProvider,generationPolicy,callLedger,process.env,{excerptSources:process.env.STUDYC_SLIM==='1',startGateway:command==='serve'}),provider=generation.provider;
    if (command !== 'serve') {
      await generation.close();
      await db.close();
      console.log(JSON.stringify({ ok: true, command, service: 'studyc', release: config.releaseId }));
      return;
    }
    const generationStore = generation.store;
    const app = createApp(db, { releaseId: config.releaseId, rateLimitSecret: config.rateLimitSecret, fileRoot, generationStore, callLedger,memoryController:generation.memory,planPersonalizationEnabled:generation.planPersonalizationEnabled });
    const materialIndexer=startMaterialIndexer(db,{enabled:indexingEnabled});
    const knowledgeWorker=startKnowledgeEvidenceWorker(db,{onError:()=>console.error(JSON.stringify({event:'knowledge_rebuild_failed',service:'studyc'}))});
    let sweeping: Promise<void> | undefined;
    const sweep = () => {
      if (sweeping) return;
      sweeping = reconcileStoredFiles(db, fileRoot, FILE_ORPHAN_GRACE_MS).catch(() => {
        console.error(JSON.stringify({ event: 'file_reconcile_failed', service: 'studyc' }));
      }).then(() => undefined).finally(() => { sweeping = undefined; });
    };
    sweep();
    const sweepTimer = setInterval(sweep, 60_000);
    sweepTimer.unref();
    const server = serve({ fetch: app.fetch, port: config.port, hostname: '127.0.0.1' }, () => {
      console.log(JSON.stringify({ event: 'server_started', service: 'studyc', release: config.releaseId }));
    });
    const worker = provider ? startGenerationWorker(generationStore, provider, {
      onError: () => console.error(JSON.stringify({ event: 'generation_worker_failed', service: 'studyc' })),
    }) : undefined;
    let stopping = false;
    for (const signal of ['SIGINT', 'SIGTERM'] as const) process.once(signal, () => {
      if (stopping) return;
      stopping = true;
      clearInterval(sweepTimer);
      const timeout = setTimeout(() => process.exit(1), 25000).unref();
      const httpClosed = new Promise<void>(resolve => server.close(() => resolve()));
      const stopped=Promise.resolve(worker?.stop()).then(()=>{if('closeAllConnections' in server)server.closeAllConnections();return Promise.all([generation.close(),materialIndexer.stop(),knowledgeWorker.stop()])});
      void Promise.all([httpClosed, stopped, sweeping]).then(() => db.close()).then(() => {
        clearTimeout(timeout); process.exit(0);
      }).catch(() => {
        console.error(JSON.stringify({ event: 'shutdown_failed', service: 'studyc' }));
        clearTimeout(timeout); process.exit(1);
      });
    });
  } catch (error) { await db.close(); throw error; }
}

// Never emit exception messages from configuration, database drivers, or upstream requests.
for (const event of ['unhandledRejection', 'uncaughtException'] as const) process.on(event, () => {
  console.error(JSON.stringify({ event: 'process_failed', service: 'studyc' })); process.exit(1);
});
void main().catch(() => {
  console.error(JSON.stringify({ event: 'startup_failed', service: 'studyc' })); process.exitCode = 1;
});
