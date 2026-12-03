import importlib.util, json, os, tempfile, unittest
from pathlib import Path
spec=importlib.util.spec_from_file_location('backup',Path(__file__).with_name('backup.py'));ops=importlib.util.module_from_spec(spec);spec.loader.exec_module(ops)
class BackupManifestTest(unittest.TestCase):
 def setUp(self):
  self.temp=tempfile.TemporaryDirectory();self.root=Path(self.temp.name).resolve();os.chmod(self.root,0o700)
 def tearDown(self):self.temp.cleanup()
 def bundle(self):
  (self.root/'data').mkdir();(self.root/'data'/'source').write_text('private synthetic state');m={'kind':ops.KIND,'engine':'pglite','image':'sha256:'+'a'*64,'files':ops.tree(self.root),'volumes':[]};ops.write_json(self.root/'manifest.json',m);return m
 def test_verified_inventory_rejects_tampering_missing_and_extra_files(self):
  self.bundle();ops.verify(self.root);(self.root/'data'/'source').write_text('changed')
  with self.assertRaisesRegex(ops.OpsError,'checksum'):ops.verify(self.root)
 def test_path_traversal_and_symlink_are_rejected(self):
  m=self.bundle();m['files']={'../escape':'a'*64};(self.root/'manifest.json').write_text(json.dumps(m))
  with self.assertRaisesRegex(ops.OpsError,'inventory'):ops.verify(self.root)
  (self.root/'bad-link').symlink_to('/etc/passwd')
  with self.assertRaisesRegex(ops.OpsError,'symlink'):ops.tree(self.root)
 def test_private_permissions_required(self):
  self.bundle();os.chmod(self.root/'manifest.json',0o644)
  with self.assertRaisesRegex(ops.OpsError,'private'):ops.verify(self.root)
 def test_volume_identity_and_namespace_must_match(self):
  d={'runtime_key':'a1111111-1111-4111-8111-111111111111','user_id':'b2222222-2222-4222-8222-222222222222','epoch':2};info={'Driver':'local','Labels':ops.labels(d,'restore-1234abcd')};ops.owner(info,d,'restore-1234abcd')
  with self.assertRaisesRegex(ops.OpsError,'owner'):ops.owner(info,d)
  self.assertNotEqual(ops.volume(d),ops.volume(d,'restore-1234abcd'))
 def test_active_manager_prevents_backup_even_without_live_api(self):
  (self.root/'manager.lock').write_text('{}')
  with self.assertRaisesRegex(ops.OpsError,'stop_manager'):ops.quiet(self.root,[],31999)
if __name__=='__main__':unittest.main()

class ResetJournalRecoveryTest(unittest.TestCase):
 def setUp(self):
  self.temp=tempfile.TemporaryDirectory();self.root=Path(self.temp.name).resolve()
  for n in ['old','latest','merged']:(self.root/n).mkdir(mode=0o700)
 def tearDown(self):self.temp.cleanup()
 def record(self,user,identifier):
  r={'schemaVersion':1,'id':identifier,'userId':user,'fromEpoch':1,'toEpoch':2};return {'record':r,'sha256':ops.hashlib.sha256(json.dumps(r,separators=(',',':')).encode()).hexdigest()}
 def save(self,name,rows):
  p=self.root/name/'resets.jsonl';p.write_text(''.join(json.dumps(x,separators=(',',':'))+'\n' for x in rows));os.chmod(p,0o600)
 def test_union_retains_clears_missing_from_either_journal(self):
  a=self.record('a1111111-1111-4111-8111-111111111111','c1111111-1111-4111-8111-111111111111');b=self.record('b2222222-2222-4222-8222-222222222222','d2222222-2222-4222-8222-222222222222');self.save('old',[a]);self.save('latest',[b]);self.assertEqual(ops.merge_journals(self.root/'old',self.root/'latest',self.root/'merged'),2);self.assertEqual(len(ops.read_journal(self.root/'merged')),2)
 def test_conflicting_clear_records_fail_closed(self):
  a=self.record('a1111111-1111-4111-8111-111111111111','c1111111-1111-4111-8111-111111111111');b=self.record('a1111111-1111-4111-8111-111111111111','d2222222-2222-4222-8222-222222222222');self.save('old',[a]);self.save('latest',[b])
  with self.assertRaisesRegex(ops.OpsError,'conflicting'):ops.merge_journals(self.root/'old',self.root/'latest',self.root/'merged')
 def test_truncated_or_changed_clear_is_rejected(self):
  a=self.record('a1111111-1111-4111-8111-111111111111','c1111111-1111-4111-8111-111111111111');self.save('latest',[a]);p=self.root/'latest'/'resets.jsonl';p.write_text(p.read_text().rstrip())
  with self.assertRaisesRegex(ops.OpsError,'truncated'):ops.read_journal(self.root/'latest')

class RetentionTest(unittest.TestCase):
 def test_only_old_retired_state_and_expired_non_latest_backups_are_candidates(self):
  import retention
  with tempfile.TemporaryDirectory() as temp:
   root=Path(temp).resolve();state=root/'state';(state/'runtimes').mkdir(parents=True);backups=root/'backups';backups.mkdir();now=ops.time.time();d={'id':'a1111111-1111-4111-8111-111111111111','user_id':'b2222222-2222-4222-8222-222222222222','runtime_key':'c3333333-3333-4333-8333-333333333333','epoch':1};directory=state/'runtimes'/d['runtime_key'];directory.mkdir();ops.write_json(directory/'runtime.json',d);ops.write_json(directory/'retired.json',d);os.utime(directory/'retired.json',(now-8*86400,now-8*86400))
   for name,days in [('old',50),('latest',40)]:
    bundle=backups/name;bundle.mkdir();(bundle/'state').write_text('synthetic');ops.write_json(bundle/'manifest.json',{'kind':ops.KIND,'engine':'pglite','image':'sha256:'+'a'*64,'volumes':[],'createdAt':ops.datetime.fromtimestamp(now-days*86400,ops.timezone.utc).isoformat(),'files':ops.tree(bundle)})
   runtimes,expired=retention.candidates(state,backups,'',now);self.assertEqual(runtimes,[d]);self.assertEqual([p.name for p in expired],['old']);self.assertTrue((backups/'latest').exists())
