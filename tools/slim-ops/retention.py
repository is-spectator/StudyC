#!/usr/bin/env python3
"""Fixed minimum retention, explicit apply, never purges the independent journal."""
import argparse,json,os,shutil,time
from pathlib import Path
import backup as ops

def candidates(state,backups,ns,now):
 runtimes=[]
 for d in ops.descriptors(state):
  directory=state/'runtimes'/d['runtime_key'];marker=directory/'retired.json'
  if marker.exists():
   if ops.private_json(str(marker))!=d:raise ops.OpsError('retirement_owner_mismatch')
   if now-marker.stat().st_mtime>=7*86400:runtimes.append(d)
 bundles=[]
 for p in backups.iterdir():
  if p.is_symlink():raise ops.OpsError('backup_symlink_refused')
  if p.is_dir() and (p/'manifest.json').exists():
   m=ops.verify(p);bundles.append((p,ops.datetime.fromisoformat(m['createdAt']).timestamp()))
 newest=max((x[1] for x in bundles),default=now)
 expired=[p for p,created in bundles if now-created>=30*86400 and created<newest]
 return runtimes,expired

def main():
 os.umask(0o077);p=argparse.ArgumentParser();p.add_argument('--runtime-config',required=True);p.add_argument('--backup-root',required=True);p.add_argument('--journal',required=True);p.add_argument('--api-port',required=True,type=int);p.add_argument('--apply',action='store_true');a=p.parse_args()
 try:
  config=ops.private_json(a.runtime_config);state=ops.absolute(config['stateRoot']);root=ops.absolute(a.backup_root);journal=ops.absolute(a.journal);ns=config.get('namespace','')
  if root==state or root==journal or root in journal.parents or state in root.parents or journal in root.parents:raise ops.OpsError('retention_paths_overlap')
  retired,bundles=candidates(state,root,ns,time.time())
  if a.apply:
   ops.quiet(state,ops.descriptors(state),a.api_port,ns)
   for d in retired:
    name=ops.volume(d,ns);ops.owner(ops.inspect(name,'volume'),d,ns);ops.run(['docker','volume','rm',name]);shutil.rmtree(state/'runtimes'/d['runtime_key'])
   for directory in bundles:shutil.rmtree(directory)
  print(json.dumps({'state':'applied' if a.apply else 'dry_run','runtimeRetentionDays':7,'backupRetentionDays':30,'retiredRuntimes':len(retired),'expiredBackups':len(bundles),'journalPreserved':True,'latestBackupPreserved':True}));return 0
 except (ops.OpsError,ValueError,KeyError,OSError):print(json.dumps({'state':'failed','code':'retention_validation_failed'}));return 1
if __name__=='__main__':raise SystemExit(main())
