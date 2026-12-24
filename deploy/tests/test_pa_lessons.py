"""Offline routing and activation checks for public, digest-addressed PA lessons."""
import base64
import hashlib
import json
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest

DEPLOY = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(DEPLOY))
from pa_lessons import check_mapping, lesson_location


# WAV structural fixture with a zero-filled payload, no synthesized narration.
WAV = bytes.fromhex('524946468409000057415645666d74201000000001000100c05d000080bb0000020010006461746160090000') + bytes(2400)
CLIP = 'data:audio/wav;base64,' + base64.b64encode(WAV).decode()
PART = {'narration': {str(i): CLIP for i in range(6)}}
DATA = json.dumps({'questions': [{'lesson': dict(PART, course=PART)}]})
SCRIPTS = ['window.assets = "onload";\r\n', '\nwindow.title = "试播";\n']
HTML = (f'<!doctype html><html><script type="application/json" id="lesson-data">{DATA}</script>'
        f'<body><script>{SCRIPTS[0]}</script><script type="module">{SCRIPTS[1]}</script></body></html>')
HASHES = ['sha256-' + base64.b64encode(hashlib.sha256(s.replace('\r\n', '\n').encode()).digest()).decode()
          for s in SCRIPTS]


class LessonRouting(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name).resolve() / 'pa'
        self.root.mkdir()
        self.registry = self.root / 'registry.json'
        self.entry = self.write_page(HTML)
        self.current = self.entry['sha256']
        self.origin = {'schemaVersion': 1, 'current': self.current, 'releases': [self.entry]}
        self.select(self.origin)

    def select(self, registry):
        self.registry.write_text(json.dumps(registry))

    def write_page(self, page, version=1):
        digest = hashlib.sha256(page.encode()).hexdigest()
        path = self.root / digest
        path.mkdir()
        (path / 'index.html').write_bytes(page.encode())
        return {
            'sha256': digest, 'scriptHashes': HASHES, 'version': version,
            'status': 'approved', 'durationMs': 600, 'planSha256': 'a' * 64,
            'compilerCommit': 'b' * 40, 'playerSha256': 'c' * 64,
            'courseId': 'fraction-bottles', 'courseVersion': 1,
            'stepId': 'fraction-bottles:transfer', 'trigger': 'value_incorrect',
            'variationFingerprints': [digit * 64 for digit in '1234'],
            'audio': {'provider': 'bailian', 'mode': 'sponsored', 'embedded': True, 'clips': 12},
            'review': {'reviewer': 'reviewer-01', 'approvedAt': '2026-12-24T00:00:00.000Z'},
        }

    def render(self, output, *options, failure=False):
        candidate = self.root.parent / output
        result = subprocess.run(
            [sys.executable, str(DEPLOY / 'render-config.py'), '--study-cert', '/cert/study.pem',
             '--study-key', '/cert/study.key', '--planplan-cert', '/cert/plan.pem', '--planplan-key',
             '/cert/plan.key', '--planplan-root', '/opt/planplan', '--output', str(candidate), *options],
            capture_output=True, text=True, timeout=10)
        if failure:
            self.assertEqual(result.returncode, 2)
            self.assertFalse(candidate.exists())
            return
        self.assertEqual(result.returncode, 0, result.stderr)
        return ((candidate / 'clyna-study.conf').read_text(), (candidate / 'clyna-planplan-alias.conf').read_text(),
                json.loads((candidate / 'review.json').read_text())['paLesson'])

    def test_disabled_is_denied_and_enabled_keeps_study_and_planplan_headers(self):
        off, alias, old = self.render('off')
        self.assertIsNone(old)
        self.assertIn('location ^~ /pa-lessons { return 404; }', off)
        self.assertNotIn('location = /pa-lessons/', off)
        on, other, review = self.render('on', '--pa-lessons-root', str(self.root))
        self.assertEqual(other, alias)
        block, details = lesson_location(str(self.root))
        self.assertEqual(on.replace(block, ''), off)
        self.assertEqual(details, review)
        self.assertIn('X-Frame-Options DENY', off)
        self.assertIn("frame-ancestors 'none'", off)
        self.assertNotIn('proxy_pass', block)
        self.assertNotIn('allow-same-origin', block)
        self.assertNotIn('DENY', block)
        uri = f'/pa-lessons/{self.current}/index.html'
        self.assertEqual(review['uri'], uri)
        for value in [f'location = {uri}', f'if ($request_uri != "{uri}") {{ return 404; }}',
                      f'alias {self.root}/{self.current}/index.html;', 'disable_symlinks on;',
                      'if ($request_method !~ ^(GET|HEAD)$) { return 405; }',
                      'X-Frame-Options SAMEORIGIN always;', 'Cache-Control "no-store" always;',
                      "frame-ancestors 'self'", "default-src 'none'", "form-action 'none'", "connect-src 'none'",
                      'media-src data:', 'sandbox allow-scripts', f"script-src '{HASHES[0]}' '{HASHES[1]}';"]:
            self.assertIn(value, block)
        check_mapping(on, review)
        self.select(dict(self.origin, current=None))
        disabled = self.render('stopped', '--pa-lessons-root', str(self.root), '--enable-study-api')[0]
        self.assertNotIn('location = /pa-lessons/', disabled)
        self.assertIn('location ^~ /pa-lessons { return 404; }', disabled)

    def test_switch_and_rollback_expose_one_approved_version_only(self):
        next_item = self.write_page(HTML.replace('<body>', '<body id="second">'), version=2)
        next_item['audio'].update(mode='direct', model='qwen-audio-3.1-tts-plus', voice='longanfengyue_v3.1')
        v2 = next_item['sha256']
        self.origin['releases'].append(next_item)
        for selected, hidden in [(v2, self.current), (self.current, v2)]:
            self.select(dict(self.origin, current=selected))
            block, metadata = lesson_location(str(self.root))
            self.assertIn(selected, block)
            self.assertNotIn(hidden, block)
            self.assertEqual(metadata['current'], selected)
        self.entry['status'] = 'revoked'
        self.select(dict(self.origin, current=None))
        self.assertEqual(lesson_location(str(self.root)), ('', None))
        with self.assertRaises(ValueError):
            check_mapping(block, metadata)

    def test_invalid_approval_audio_or_digest_is_never_mapped(self):
        for fields in [
            {'status': 'revoked'}, {'status': 'pending'}, {'review': {}}, {'review': None},
            {'durationMs': 0}, {'planSha256': ''}, {'courseId': 'other'}, {'review': {'reviewer': 'x', 'approvedAt': 'bad'}},
            {'variationFingerprints': ['1' * 64] * 4}, {'stepId': 'other'}, {'trigger': 'wrong'},
            {'sha256': '../bad'}, {'scriptHashes': HASHES[::-1]}, {'scriptHashes': ["'unsafe-inline'"]},
            *({'audio': dict(self.entry['audio'], **patch)} for patch in
              [{'embedded': False}, {'mode': 'direct'}, {'provider': 'system'}, {'clips': 11},
               {'mode': 'direct', 'voice': 'other', 'model': 'qwen-audio-3.1-tts-plus'}]),
        ]:
            self.select(dict(self.origin, releases=[dict(self.entry, **fields)]))
            with self.subTest(fields=fields), self.assertRaises(ValueError):
                lesson_location(str(self.root))
        self.render('invalid', '--pa-lessons-root', str(self.root), failure=True)

    def test_bad_or_ambiguous_index_stops_rendering(self):
        for fields in [{'current': '../another'}, {'current': 'd' * 64}, {'current': []},
                       {'releases': [self.entry, self.entry]}, {'schemaVersion': True}, {'schemaVersion': 2}]:
            self.select(dict(self.origin, **fields))
            with self.subTest(fields=fields), self.assertRaises(ValueError):
                lesson_location(str(self.root))
        self.registry.write_text('{"schemaVersion":1,"current":null,"current":null,"releases":[]}')
        with self.assertRaises(ValueError):
            lesson_location(str(self.root))

    def test_rehashing_a_malformed_page_does_not_enable_it(self):
        for old, new in [
            ('<body>', '<body onload="external()">'), ('<body>', '<meta http-equiv="Refresh" content="0">'),
            ('<script>', '<script src="other.js">'), ('type="module"', 'type="module" nonce="x"'),
            ('type="application/json"', 'type="module"'), ('</body>', '<script>extra()</script></body>'),
            ('</script></body>', '</body>'), ('window.assets', 'window.other'), (CLIP, ''),
            (CLIP, 'https://example.invalid/clip'), (CLIP, CLIP[:-8]), (CLIP, CLIP.replace('UklG', 'AAAA')),
        ]:
            item = self.write_page(HTML.replace(old, new, 1))
            self.select(dict(self.origin, current=item['sha256'], releases=[item]))
            with self.subTest(change=new[:40]), self.assertRaises(ValueError):
                lesson_location(str(self.root))

    def test_activation_rechecks_files_and_current_mapping(self):
        block, review = lesson_location(str(self.root))
        for modified, data in [(block, None), (block + block, review),
                               (block.replace('SAMEORIGIN', 'DENY'), review),
                               (block, dict(review, current='b' * 64))]:
            with self.assertRaises(ValueError):
                check_mapping(modified, data)
        (self.root / self.current / 'index.html').write_text(HTML + 'changed')
        with self.assertRaises(ValueError):
            check_mapping(block, review)
        self.render('changed', '--pa-lessons-root', str(self.root), failure=True)

    def test_unsafe_paths_and_linked_files_are_rejected(self):
        alias = self.root.parent / 'alias'
        alias.symlink_to(self.root)
        for path in [str(alias), '../relative', '/', str(self.root) + ';']:
            with self.assertRaises(ValueError):
                lesson_location(path)
        for path in [self.registry, self.root / self.current / 'index.html', self.root / self.current]:
            original = path.rename(self.root.parent / path.name)
            path.symlink_to(original)
            with self.assertRaises(ValueError):
                lesson_location(str(self.root))
            path.unlink()
            original.rename(path)


if __name__ == '__main__':
    unittest.main()
