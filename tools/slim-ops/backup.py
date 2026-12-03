#!/usr/bin/env python3
"""Offline local-PGlite + complete native-volume recovery. No remote access.
Backups contain private account/runtime state and must stay in protected storage.
"""
import argparse, hashlib, json, os, re, shutil, socket, subprocess, sys, time
from datetime import datetime, timezone
from pathlib import Path

KIND='studyc-slim-backup-v1'
UUID=re.compile(r'^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$')
IMAGE=re.compile(r'^sha256:[a-f0-9]{64}$')
NAMESPACE=re.compile(r'^restore-[a-f0-9]{8,16}$')
class OpsError(Exception): pass

def absolute(value, exists=True):
    p=Path(value)
    if any(c in str(p) for c in ',\r\n') or not p.is_absolute() or p.resolve()!=p or (exists and not p.exists()): raise OpsError('absolute_non_symlink_path_required')
    return p

def private_json(path):
    p=absolute(path)
    if not p.is_file() or p.stat().st_mode & 0o077 or p.stat().st_size>1024*1024: raise OpsError('private_json_required')
    return json.loads(p.read_text())

def write_json(path, obj):
    with path.open('x') as f:
        os.chmod(path,0o600);json.dump(obj,f,ensure_ascii=False,indent=2);f.write('\n');f.flush();os.fsync(f.fileno())

def run(args, timeout=120):
    try: return subprocess.run(args,check=True,capture_output=True,text=True,timeout=timeout).stdout.strip()
    except (subprocess.SubprocessError,OSError): raise OpsError('bounded_command_failed') from None

def inspect(name, kind=None):
    return json.loads(run(['docker',*([kind,'inspect'] if kind else ['inspect']),name]))[0]

def sha(path):
    h=hashlib.sha256()
    with path.open('rb') as f:
        for b in iter(lambda:f.read(1024*1024),b''):h.update(b)
    return h.hexdigest()

def tree(path):
    result={}
    for p in sorted(path.rglob('*')):
        if p.is_symlink():raise OpsError('host_state_symlink_refused')
        if p.is_file():result[str(p.relative_to(path))]=sha(p)
    return result

def protect(path):
    os.chmod(path,0o700)
    for p in path.rglob('*'):
        if p.is_symlink():raise OpsError('host_state_symlink_refused')
        os.chmod(p,0o700 if p.is_dir() else 0o600)

def sync_tree(root):
    for p in root.rglob('*'):
        if p.is_file():
            with p.open('rb') as f:os.fsync(f.fileno())
    for p in [*reversed([p for p in root.rglob('*') if p.is_dir()]),root]:
        fd=os.open(p,os.O_RDONLY)
        try:os.fsync(fd)
        finally:os.close(fd)

def descriptors(root):
    out=[]
    for d in sorted((root/'runtimes').iterdir()):
        if not UUID.fullmatch(d.name) or d.is_symlink():raise OpsError('unrecognised_runtime_directory')
        x=private_json(str(d/'runtime.json'))
        if set(x)!={'id','user_id','epoch','runtime_key'} or not all(UUID.fullmatch(x[k]) for k in ['id','user_id','runtime_key']) or d.name!=x['runtime_key'] or type(x['epoch']) is not int or x['epoch']<1:raise OpsError('runtime_descriptor_invalid')
        out.append(x)
    return out

def prefix(ns):return ns+'-' if ns else ''
def volume(d,ns=''):return 'studyc-letta-state-'+prefix(ns)+d['runtime_key']
def container(d,ns=''):return 'studyc-letta-'+prefix(ns)+d['runtime_key']
def labels(d,ns=''):return {'ai.clyna.studyc.managed':'1','ai.clyna.studyc.runtime_key':d['runtime_key'],'ai.clyna.studyc.user_id':d['user_id'],'ai.clyna.studyc.epoch':str(d['epoch']),**({'ai.clyna.studyc.namespace':ns} if ns else {})}
def owner(info,d,ns=''):
    if info.get('Driver')!='local' or info.get('Options'):raise OpsError('volume_driver_refused')
    actual=info.get('Labels') or {}
    if any(actual.get(k)!=v for k,v in labels(d,ns).items()) or (actual.get('ai.clyna.studyc.namespace') or '')!=ns:raise OpsError('volume_owner_mismatch')

def quiet(root,ds,port,ns=''):
    if (root/'manager.lock').exists():raise OpsError('stop_manager_before_backup')
    with socket.socket() as s:
        s.settimeout(.25)
        if s.connect_ex(('127.0.0.1',port))==0:raise OpsError('stop_api_before_backup')
    running=set(run(['docker','ps','--format','{{.Names}}']).splitlines())
    if any(container(d,ns) in running for d in ds):raise OpsError('owned_runtime_is_running')

def helper(image,uid,gid,mounts,command,root=False):
    args=['docker','run','--rm','--network','none','--read-only','--cap-drop','ALL','--security-opt','no-new-privileges','--pids-limit','32','--memory','128m','--user',f'{uid}:{gid}']
    if root:args+=['--cap-add','CHOWN']
    for m in mounts:args+=['--mount',m]
    return run(args+['--entrypoint',command[0],image,*command[1:]],120)

def verify(bundle):
    m=private_json(str(bundle/'manifest.json'))
    if m.get('kind')!=KIND or m.get('engine')!='pglite' or not IMAGE.fullmatch(m.get('image','')):raise OpsError('backup_manifest_invalid')
    files=m.get('files',{})
    if not files or any(Path(k).is_absolute() or '..' in Path(k).parts for k in files):raise OpsError('backup_file_inventory_invalid')
    actual=tree(bundle);actual.pop('manifest.json',None)
    if actual!=files:raise OpsError('backup_checksum_mismatch')
    for x in m.get('volumes',[]):
        if not UUID.fullmatch(x.get('descriptor',{}).get('runtime_key','')) or x.get('archive')!=x['descriptor']['runtime_key']+'.tar':raise OpsError('backup_volume_invalid')
    return m

def backup(args):
    started=time.time();root=absolute(args.data_root);config=private_json(args.runtime_config);state=absolute(config['stateRoot']);journal=absolute(args.journal);target=absolute(args.target,False)
    if target.exists() or root not in state.parents or root in target.parents or journal==root or root in journal.parents:raise OpsError('backup_paths_must_be_separate')
    ds=descriptors(state);ns=config.get('namespace','')
    if ns and not NAMESPACE.fullmatch(ns):raise OpsError('namespace_invalid')
    quiet(state,ds,args.api_port,ns)
    if not IMAGE.fullmatch(config['image']):raise OpsError('immutable_image_required')
    target.mkdir(mode=0o700);repo=Path(__file__).resolve().parents[2]
    # A genuine offline database read verifies migration fingerprints, waits for
    # no external runs and records only row counts/hashes, not material text.
    run([str(repo/'server/node_modules/.bin/tsx'),str(repo/'server/scripts/ops-snapshot.ts'),'--data-root',str(root),'--output',str(target/'database-receipt.json')])
    receipt=private_json(str(target/'database-receipt.json'));known={d['runtime_key'] for d in ds}
    if any(r['status']=='ready' and r['runtime_key'] not in known for r in receipt.get('runtimes',[])):raise OpsError('ready_runtime_state_missing')
    journal_before=tree(journal);original=tree(root);shutil.copytree(root,target/'data');protect(target/'data');shutil.copytree(journal,target/'reset-journal');protect(target/'reset-journal');(target/'volumes').mkdir(mode=0o700)
    volumes=[]
    for d in ds:
        name=volume(d,ns);owner(inspect(name,'volume'),d,ns);archive=d['runtime_key']+'.tar'
        helper(config['image'],config['uid'],config['gid'],[f'type=volume,src={name},dst=/state,readonly',f'type=bind,src={target}/volumes,dst=/backup'],['tar','-cf','/backup/'+archive,'-C','/state','.'])
        os.chmod(target/'volumes'/archive,0o600);volumes.append({'descriptor':d,'archive':archive})
    quiet(state,ds,args.api_port,ns)
    if original!=tree(root) or journal_before!=tree(journal):raise OpsError('host_state_changed_during_backup')
    sync_tree(target)
    m={'kind':KIND,'engine':'pglite','createdAt':datetime.now(timezone.utc).isoformat(),'sourceDataRoot':str(root),'stateRelative':str(state.relative_to(root)),'namespace':ns,'image':config['image'],'uid':config['uid'],'gid':config['gid'],'sdk':'0.8.90','app':'0.34.77','node':'24.22.1','completeNativeState':True,'volumes':volumes,'durationSeconds':round(time.time()-started,3),'files':tree(target)}
    write_json(target/'manifest.json',m);verify(target)
    return {'state':'backed_up','directory':str(target),'volumes':len(volumes),'durationSeconds':m['durationSeconds']}

def read_journal(directory):
    if any(p.name!='resets.jsonl' for p in directory.iterdir()):raise OpsError('unrecognised_journal_layout')
    path=directory/'resets.jsonl'
    if not path.exists():return []
    if path.is_symlink() or path.stat().st_mode&0o077:raise OpsError('private_journal_required')
    text=path.read_text()
    if text and not text.endswith('\n'):raise OpsError('truncated_reset_journal')
    rows=[]
    for line in text.splitlines():
        item=json.loads(line);r=item.get('record',{});keys=['schemaVersion','id','userId','fromEpoch','toEpoch']
        if set(item)!={'record','sha256'} or set(r)!=set(keys) or r['schemaVersion']!=1 or any(not UUID.fullmatch(r[k]) for k in ['id','userId']) or type(r['fromEpoch']) is not int or r['fromEpoch']<1 or r['toEpoch']!=r['fromEpoch']+1:raise OpsError('reset_record_invalid')
        canonical={k:r[k] for k in keys};digest=hashlib.sha256(json.dumps(canonical,separators=(',',':'),ensure_ascii=False).encode()).hexdigest()
        if digest!=item['sha256']:raise OpsError('reset_record_checksum_invalid')
        rows.append({'record':canonical,'sha256':digest})
    return rows

def merge_journals(backup, latest, output):
    seen={};epochs={}
    for x in [*read_journal(backup),*read_journal(latest)]:
        r=x['record'];key=(r['userId'],r['fromEpoch'])
        if r['id'] in seen and seen[r['id']]!=x or key in epochs and epochs[key]!=x:raise OpsError('conflicting_reset_journals')
        seen[r['id']]=x;epochs[key]=x
    path=output/'resets.jsonl'
    text=''.join(json.dumps(x,separators=(',',':'),ensure_ascii=False)+'\n' for x in sorted(seen.values(),key=lambda x:(x['record']['userId'],x['record']['fromEpoch'])))
    with path.open('w') as f:os.chmod(path,0o600);f.write(text);f.flush();os.fsync(f.fileno())
    return len(seen)

def restore(args):
    started=time.time();bundle=absolute(args.backup);m=verify(bundle);dest=absolute(args.target,False);latest=absolute(args.latest_journal);ns=args.namespace
    if not NAMESPACE.fullmatch(ns) or dest.exists() or str(dest)==m['sourceDataRoot'] or bundle in dest.parents or dest in bundle.parents:raise OpsError('fresh_isolated_restore_required')
    inspect(m['image'],'image');dest.mkdir(mode=0o700);shutil.copytree(bundle/'data',dest/'data');protect(dest/'data')
    # The independently retained latest journal supersedes the backup copy. The
    # application must replay it before accepting traffic; never restore only an
    # old journal. Both copies remain available for audit.
    shutil.copytree(bundle/'reset-journal',dest/'backup-reset-journal');protect(dest/'backup-reset-journal');journal_before=tree(latest);shutil.copytree(latest,dest/'reset-journal');protect(dest/'reset-journal');merged_records=merge_journals(bundle/'reset-journal',latest,dest/'reset-journal')
    if journal_before!=tree(latest):raise OpsError('journal_changed_during_restore')
    if (dest/'data'/m['stateRelative']/'manager.lock').exists():raise OpsError('backup_contains_active_manager_lock')
    made=[]
    for x in m['volumes']:
        d=x['descriptor'];name=volume(d,ns)
        existing=run(['docker','volume','ls','--format','{{.Name}}']).splitlines()
        if name in existing:raise OpsError('restore_volume_already_exists')
        labelargs=[]
        for k,v in labels(d,ns).items():labelargs+=['--label',k+'='+v]
        run(['docker','volume','create',*labelargs,name]);owner(inspect(name,'volume'),d,ns);made.append(name)
        helper(m['image'],0,0,[f'type=volume,src={name},dst=/state'],['chown',f"{m['uid']}:{m['gid']}",'/state'],root=True)
        entries=helper(m['image'],m['uid'],m['gid'],[f'type=bind,src={bundle}/volumes,dst=/backup,readonly'],['tar','-tf','/backup/'+x['archive']]).splitlines()
        if any(Path(e).is_absolute() or '..' in Path(e).parts for e in entries):raise OpsError('archive_path_refused')
        helper(m['image'],m['uid'],m['gid'],[f'type=volume,src={name},dst=/state',f'type=bind,src={bundle}/volumes,dst=/backup,readonly'],['tar','--no-same-owner','-xpf','/backup/'+x['archive'],'-C','/state'])
        # A second archive of the restored volume must preserve every byte of
        # archived state, path, type and mode; timestamps are checked by tar too.
        helper(m['image'],m['uid'],m['gid'],[f'type=volume,src={name},dst=/state',f'type=bind,src={bundle}/volumes,dst=/backup,readonly'],['tar','--compare','--file','/backup/'+x['archive'],'--directory','/state'])
    result={'mergedResetRecords':merged_records,'state':'restored_offline_requires_journal_replay','directory':str(dest),'namespace':ns,'stateRoot':str(dest/'data'/m['stateRelative']),'volumes':made,'durationSeconds':round(time.time()-started,3),'sourceBackupCreatedAt':m['createdAt'],'rpoSecondsAtRestore':round(max(0,time.time()-datetime.fromisoformat(m['createdAt']).timestamp()),3)}
    sync_tree(dest);write_json(dest/'restore-receipt.json',result);return result

def main():
    os.umask(0o077);p=argparse.ArgumentParser();s=p.add_subparsers(dest='command',required=True)
    b=s.add_parser('backup');b.add_argument('--data-root',required=True);b.add_argument('--runtime-config',required=True);b.add_argument('--journal',required=True);b.add_argument('--target',required=True);b.add_argument('--api-port',required=True,type=int)
    v=s.add_parser('verify');v.add_argument('--backup',required=True)
    r=s.add_parser('restore');r.add_argument('--backup',required=True);r.add_argument('--target',required=True);r.add_argument('--latest-journal',required=True);r.add_argument('--namespace',required=True)
    args=p.parse_args()
    try:
        result=backup(args) if args.command=='backup' else restore(args) if args.command=='restore' else {'state':'verified','volumes':len(verify(absolute(args.backup))['volumes'])}
        print(json.dumps(result,ensure_ascii=False))
    except (OpsError,ValueError,KeyError,OSError) as error:
        print(json.dumps({'state':'failed','code':str(error) if isinstance(error,OpsError) else 'invalid_private_state'}));return 1
    return 0
if __name__=='__main__':sys.exit(main())
