"""Offline deployment safety checks, using synthetic files only."""
import argparse
import configparser
from contextlib import redirect_stderr, redirect_stdout
import importlib.util
import io
import json
import re
from pathlib import Path
import sys
import tarfile
import tempfile
import unittest
from unittest.mock import patch

DEPLOY = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(DEPLOY))
from release_lib import add_tar_file, collect, describe, read_archive


def module(name):
    spec = importlib.util.spec_from_file_location(name.replace('-', '_'), DEPLOY / (name + '.py'))
    result = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(result)
    return result


renderer = module('render-config')
origins = module('merge-origins')
activation = module('activate-release')


class ReleaseChecks(unittest.TestCase):
    def test_release_manifest_detects_modified_artifact(self):
        with tempfile.TemporaryDirectory() as temp:
            archive = Path(temp) / 'candidate.tar.gz'
            files = {'index.html': b'<html>fixture</html>', 'assets/app.js': b'console.log("fixture")'}
            manifest = describe(files)
            with tarfile.open(archive, 'w:gz') as bundle:
                add_tar_file(bundle, 'release.json', json.dumps(manifest).encode())
                for name, data in files.items():
                    add_tar_file(bundle, 'web/' + name, data)
            self.assertEqual(read_archive(archive)[0], manifest)
            with tarfile.open(archive, 'w:gz') as bundle:
                add_tar_file(bundle, 'release.json', json.dumps(manifest).encode())
                for name, data in files.items():
                    add_tar_file(bundle, 'web/' + name, data + b'tampered')
            with self.assertRaises(ValueError):
                read_archive(archive)

    def test_traversal_and_symlink_archives_are_rejected(self):
        with tempfile.TemporaryDirectory() as temp:
            archive = Path(temp) / 'bad.tar.gz'
            with tarfile.open(archive, 'w:gz') as bundle:
                add_tar_file(bundle, 'web/../../escape.html', b'x')
            with self.assertRaises(ValueError):
                read_archive(archive)
            with tarfile.open(archive, 'w:gz') as bundle:
                item = tarfile.TarInfo('web/index.html')
                item.type = tarfile.SYMTYPE
                item.linkname = '/etc/passwd'
                bundle.addfile(item)
            with self.assertRaises(ValueError):
                read_archive(archive)

    def test_build_symlink_is_not_followed(self):
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            (root / 'index.html').write_text('fixture')
            (root / 'linked.txt').symlink_to('/etc/passwd')
            with self.assertRaises(ValueError):
                collect(root)

    def test_static_package_keeps_the_hashed_mini_app_runtime_and_styles(self):
        # Vite emits these fixed resources alongside ordinary chunks. Packaging
        # must retain both files byte-for-byte without a separate runtime copy.
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            dist = root / 'dist'
            (dist / 'assets').mkdir(parents=True)
            files = {
                'index.html': b'<html><script src="/assets/main-abcd.js"></script></html>',
                'assets/main-abcd.js': b'const runtime="/assets/mini-app-runtime-abcd.js"; const css="/assets/mini-app-runtime-efgh.css";',
                'assets/mini-app-runtime-abcd.js': b'// fixed trusted runtime\ndocument.getElementById("app").textContent="fixture";',
                'assets/mini-app-runtime-efgh.css': b'.mini-app { color: #23251d; }',
            }
            for name, data in files.items():
                (dist / name).write_bytes(data)
            argv = ['package-release.py', '--dist', str(dist), '--output', str(root / 'candidate'), '--auth-reviewed']
            with patch.object(sys, 'argv', argv), redirect_stdout(io.StringIO()):
                module('package-release').main()
            archives = list((root / 'candidate').glob('*.tar.gz'))
            self.assertEqual(len(archives), 1)
            manifest, packaged = read_archive(archives[0])
            self.assertEqual(packaged, files)
            self.assertEqual(manifest['fileCount'], 4)

    def test_merge_preserves_existing_origins_and_never_returns_other_config(self):
        result = origins.merge('AN_UNRELATED_FIELD=not-for-output\nWEB_ALLOWED_ORIGINS="https://clyna.ai,https://www.clyna.ai"\n')
        self.assertEqual(result, 'WEB_ALLOWED_ORIGINS=https://clyna.ai,https://www.clyna.ai,https://study.clyna.ai,https://planplan.clyna.ai\n')
        self.assertEqual(origins.merge(result), result)
        for text in ['WEB_ALLOWED_ORIGINS=\n', 'WEB_ALLOWED_ORIGINS=https://clyna.ai/path\n', 'WEB_ALLOWED_ORIGINS=https://clyna.ai\nWEB_ALLOWED_ORIGINS=https://other.test\n']:
            with self.assertRaises(ValueError):
                origins.merge(text)

    def test_auth_allowlist_uses_cookie_routes_and_denies_everything_else(self):
        self.assertEqual(len(renderer.AUTH_METHODS), 7)
        self.assertEqual(renderer.AUTH_METHODS['/v1/auth/web/email/reset'], 'POST')
        self.assertNotIn('/v1/auth/email/login', renderer.AUTH_METHODS)
        template = (DEPLOY / 'nginx/study.conf.in').read_text()
        self.assertIn('location ^~ /v1 { return 404; }', template)
        self.assertIn('proxy_set_header Origin $http_origin;', renderer.PROXY_DIRECTIVES)
        self.assertIn('proxy_set_header Host $http_host;', renderer.PROXY_DIRECTIVES)
        self.assertIn('proxy_next_upstream off;', renderer.PROXY_DIRECTIVES)
        for value in ['/certs/valid.pem; return 200;', '/certs/../private.pem', '/path/with space.pem']:
            with self.assertRaises(ValueError):
                renderer.safe_path(value)

    def test_study_api_routes_are_opt_in_and_do_not_change_planplan_host(self):
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            outputs = []
            for enabled in (False, True):
                output = root / ('enabled' if enabled else 'disabled')
                argv = ['render-config.py', '--study-cert', '/certs/study.pem', '--study-key', '/certs/study.key',
                        '--planplan-cert', '/certs/planplan.pem', '--planplan-key', '/certs/planplan.key',
                        '--planplan-root', '/opt/planplan-web-ui/current/web', '--output', str(output)]
                if enabled:
                    argv.append('--enable-study-api')
                with patch.object(sys, 'argv', argv), redirect_stdout(io.StringIO()):
                    renderer.main()
                text = (output / 'clyna-study.conf').read_text()
                review = json.loads((output / 'review.json').read_text())
                self.assertEqual(review['studyApiEnabled'], enabled)
                self.assertEqual(review['studyApiRoutes'], renderer.STUDY_API_ROUTES if enabled else {})
                self.assertEqual(review['authUpstream'], '127.0.0.1:8789')
                self.assertEqual(review['studyApiUpstream'], '127.0.0.1:8790' if enabled else None)
                self.assertEqual(renderer.STUDY_API_BEGIN in text, enabled)
                self.assertFalse(review['nativeClassroomEnabled'])
                self.assertNotIn('127.0.0.1:3312', text)
                self.assertNotIn('127.0.0.1:8791', text)
                for prefix in ['/studyc/', '/api/', '/_next/']:
                    self.assertIn('location ' + prefix + ' { return 404; }', text)
                self.assertIn('client_max_body_size 16k;', text)
                self.assertIn('location ^~ /v1 { return 404; }', text)
                self.assertNotIn('@STUDY_API_LOCATIONS@', text)
                # Each exact authentication route keeps the account service;
                # enabling business routes must not change its upstream.
                for path, method in renderer.AUTH_METHODS.items():
                    auth_location = re.search(r'location = ' + re.escape(path) + r' \{\n(.*?)\n    \}', text, re.S).group(1)
                    self.assertIn(f'if ($request_method != {method}) {{ return 405; }}', auth_location)
                    self.assertIn('proxy_pass http://127.0.0.1:8789;', auth_location)
                    self.assertNotIn('127.0.0.1:8790', auth_location)
                self.assertEqual(text.count('proxy_pass http://127.0.0.1:8789;'), len(renderer.AUTH_METHODS))
                self.assertEqual(text.count('proxy_pass http://127.0.0.1:8790;'), 139 if enabled else 0)
                if enabled:
                    self.assertEqual(len(review['studyApiRoutes']), 139)
                    self.assertEqual(review['studyApiBodyLimits']['nativeLaunchBytes'], 1024)
                    self.assertEqual(text.count('client_max_body_size 2m;'), 3)
                    self.assertEqual(text.count('client_max_body_size 8256k;'), 2)
                    self.assertEqual(sum(len(methods) for methods in review['studyApiRoutes'].values()), 182)
                    self.assertEqual(review['studyApiBodyLimits']['flashcardLocationBytes'], 32 * 1024)
                    self.assertEqual(review['studyApiBodyLimits']['experienceLocationBytes'], 512 * 1024)
                    self.assertEqual(review['studyApiBodyLimits']['planUnitLocationBytes'], 32 * 1024)
                    self.assertEqual(review['studyApiBodyLimits']['favoriteLocationBytes'], 1024)
                    self.assertEqual(review['studyApiBodyLimits']['assignmentSubmissionLocationBytes'], 32 * 1024)
                    self.assertEqual(review['studyApiBodyLimits']['matchLocationBytes'], 16 * 1024)
                    self.assertEqual(review['studyApiBodyLimits']['readingBuildLocationBytes'], 16 * 1024)
                    self.assertEqual(review['studyApiBodyLimits']['readingSaveLocationBytes'], 256)
                planplan = (output / 'clyna-planplan-alias.conf').read_bytes()
                self.assertIn(b'proxy_pass http://127.0.0.1:8789;', planplan)
                self.assertNotIn(b'127.0.0.1:8790', planplan)
                outputs.append(planplan)
            self.assertEqual(outputs[0], outputs[1])

    def test_native_gateway_is_opt_in_same_host_and_never_changes_planplan(self):
        with tempfile.TemporaryDirectory() as temp:
            output = Path(temp) / 'review'
            argv = ['render-config.py', '--study-cert', '/certs/study.pem', '--study-key', '/certs/study.key',
                    '--planplan-cert', '/certs/planplan.pem', '--planplan-key', '/certs/planplan.key',
                    '--planplan-root', '/opt/planplan-web-ui/current/web', '--output', str(output),
                    '--enable-native-classroom']
            with patch.object(sys, 'argv', argv), redirect_stderr(io.StringIO()), self.assertRaises(SystemExit):
                renderer.main()
            self.assertFalse(output.exists())
            with patch.object(sys, 'argv', argv + ['--enable-study-api']), redirect_stdout(io.StringIO()):
                renderer.main()
            review = json.loads((output / 'review.json').read_text())
            self.assertTrue(review['nativeClassroomEnabled'])
            native = review['nativeClassroom']
            self.assertEqual(native['webOrigin'], 'https://study.clyna.ai')
            self.assertEqual(native['webOrigin'], native['nativeOrigin'])
            self.assertEqual(native['apiOrigin'], 'http://127.0.0.1:8791')
            self.assertEqual(native['nativeUpstream'], '127.0.0.1:3312')
            alias = (output / 'clyna-planplan-alias.conf').read_text()
            self.assertNotRegex(alias, r'3312|8791|native-player|/studyc/classroom/')
            config = (output / 'clyna-study.conf').read_text()
            self.assertEqual(re.findall(r'\bserver_name\s+([^;]+);', config), ['study.clyna.ai'] * 2)
            self.assertNotRegex(config, r'@[A-Z_]+@')
            self.assertTrue(config.endswith(renderer.native_internal_server() + '\n'))
            public = config.split(renderer.native_internal_server())[0]
            self.assertIn(renderer.native_classroom_locations(), public)
            self.assertIn(renderer.study_api_locations(), public)
            self.assertEqual(public.count('127.0.0.1:3312;'), len(native['browserRoutes']))
            self.assertEqual(public.count('127.0.0.1:8790;'), len(review['studyApiRoutes']))
            self.assertNotRegex(public, r'8791|native-(?:player\$|context|exposure|practice)')
            self.assertIn('location ^~ /v1 { return 404; }', public)
            self.assertIn(renderer.SECURITY_HEADERS, public)
            self.assertEqual(public.count('X-Frame-Options SAMEORIGIN always;'), 1)
            for prefix in ['/studyc/', '/api/', '/_next/']:
                self.assertIn('location ' + prefix + ' { return 404; }', public)
                self.assertNotIn('location ^~ ' + prefix, public)

    def test_native_browser_consumers_and_method_scope(self):
        uid = '3f623e5a-1111-4111-8111-111111111111'
        stage = 'studyc-' + uid
        runtime = f'/api/persistence/runtime/sessions/chat:{stage}:{uid}:a-1:generation:1:test'
        expected = {
            '/studyc/classroom/' + uid: ('GET', '1k'),
            '/_next/static/chunks/app/studyc/classroom/[id]/page-aa2.js': ('GET|HEAD', '1k'),
            '/studyc/wordmark.svg': ('GET|HEAD', '1k'),
            '/avatars/teacher-2.png': ('GET|HEAD', '1k'),
            '/vendor/interactive/katex@0.16.38/katex.min.js': ('GET|HEAD', '1k'),
            '/api/model-config': ('GET', '1k'),
            '/api/stage-meta/' + stage: ('GET', '1k'),
            '/api/persistence/documents/' + stage: ('GET', '1k'),
            f'/api/persistence/runtime/stages/{stage}/learners/{uid}/sessions': ('GET', '1k'),
            '/api/persistence/runtime/sessions': ('POST', '16k'),
            runtime: ('GET|DELETE', '1k'),
            runtime + '/records': ('GET|POST', '1m'),
            runtime + '/status': ('PATCH', '1k'),
            '/api/chat/pi': ('POST', '2m'),
            '/api/chat/pi/whiteboard-visibility': ('POST', '16k'),
            '/api/generate/tts': ('POST', '16k'),
        }
        locations = renderer.native_classroom_locations()
        blocks = re.findall(r'location ~ "([^"]+)" \{\n(.*?)\n    \}', locations, re.S)
        tested = set()
        for path, (methods, limit) in expected.items():
            matches = [(pattern, block) for pattern, block in blocks if re.fullmatch(pattern, path)]
            self.assertEqual(len(matches), 1, path)
            pattern, body = matches[0]
            tested.add(pattern)
            self.assertIn(f'if ($request_method !~ ^({methods})$) {{ return 405; }}', body)
            self.assertIn(f'client_max_body_size {limit};', body)
            for directive in ['proxy_pass http://127.0.0.1:3312;', 'proxy_pass_request_headers off;',
                              'proxy_set_header Origin $http_origin;', 'proxy_set_header Host $http_host;',
                              'proxy_hide_header Set-Cookie;', 'proxy_buffering off;', 'proxy_next_upstream off;']:
                self.assertIn(directive, body, path)
            protected = path.startswith(('/studyc/classroom/', '/api/'))
            self.assertEqual('proxy_set_header Cookie $http_cookie;' in body, protected)
            if path.startswith('/studyc/classroom/'):
                self.assertIn('X-Frame-Options SAMEORIGIN always;', body)
                self.assertIn("frame-ancestors 'self';", body)
                self.assertIn('Cache-Control "no-store, private" always;', body)
                self.assertNotIn('X-Frame-Options DENY', body)
            else:
                # Keep the parent no-store and DENY headers inherited.
                self.assertNotIn('add_header ', body)
        self.assertEqual(len(tested), len(blocks))
        for path in ['/studyc/classroom/not-a-uuid', f'/studyc/classroom/{uid}/edit',
                     '/_next/image', '/_next/static/chunks/app.js.map', '/_next/webpack-hmr', '/_next/hmr',
                     '/api/generate-classroom', '/api/agents/import', '/api/health',
                     '/api/access-code/verify', '/api/persistence/documents',
                     f'/api/persistence/documents/{uid}', f'/api/stages/{stage}/publish',
                     '/api/persistence/runtime/learners/merge', '/api/chat/pi/other',
                     runtime + '/records/other', '/v1/auth/web/session']:
            self.assertFalse(any(re.fullmatch(pattern, path) for pattern, _ in blocks), path)

    def test_native_callbacks_are_loopback_only_and_keep_auth_checks(self):
        uid = '3f623e5a-1111-4111-8111-111111111111'
        base = '/v1/study/classroom-sessions/' + uid + '/'
        config = renderer.native_internal_server()
        self.assertEqual(config.count('listen '), 1)
        self.assertIn('listen 127.0.0.1:8791 default_server;', config)
        self.assertIn('if ($http_host != "127.0.0.1:8791") { return 403; }', config)
        self.assertIn('location / { return 404; }', config)
        self.assertIn('location = /v1/auth/web/session {\n        if ($request_method != GET) { return 405; }', config)
        self.assertEqual(config.count('proxy_pass http://127.0.0.1:8789;'), 1)
        self.assertEqual(config.count('proxy_pass '), 5)
        blocks = re.findall(r'location ~ "([^"]+)" \{\n(.*?)\n    \}', config, re.S)
        self.assertEqual(len(blocks), 4)
        for suffix, method, limit in [('native-player', 'GET', '1k'), ('native-context', 'GET', '1k'),
                                      ('native-exposure', 'POST', '16k'), ('native-practice', 'POST', '8k')]:
            bodies = [body for pattern, body in blocks if re.fullmatch(pattern, base + suffix)]
            self.assertEqual(len(bodies), 1, suffix)
            self.assertIn(f'if ($request_method != {method}) {{ return 405; }}', bodies[0])
            self.assertIn(f'client_max_body_size {limit};', bodies[0])
            self.assertIn('if ($http_x_planplan_expected_user = "") { return 403; }', bodies[0])
            self.assertIn(renderer.STUDY_PROXY_DIRECTIVES, bodies[0])
        for path in [base + 'native-player/launch', base + 'actions', base + 'native-context/extra',
                     '/v1/study/classroom-sessions/not-a-uuid/native-player', '/api/chat/pi']:
            self.assertFalse(any(re.fullmatch(pattern, path) for pattern, _ in blocks), path)

    def test_study_api_nested_routes_are_anchored_and_methods_and_headers_are_preserved(self):
        locations = renderer.study_api_locations()
        self.assertIn('location = /v1/study/sets {', locations)
        self.assertIn('location ^~ /v1/study/ {', locations)
        self.assertIn('location ~ ^/v1/study/ { return 404; }', locations)
        patterns = re.findall(r'location ~ "([^"]+)"', locations)
        self.assertEqual(len(patterns), 112)
        uuid = '3f623e5a-1111-4111-8111-111111111111'
        base = '/v1/study/sets/' + uuid
        course_paths = ['/v1/study/course-market/compare-quantities-v1',
                        '/v1/study/classroom-sessions/' + uuid,
                        '/v1/study/classroom-sessions/' + uuid + '/native-player/launch',
                        '/v1/study/classroom-sessions/' + uuid + '/actions',
                        '/v1/study/classroom-sessions/' + uuid + '/actions/' + uuid]
        valid = [base + '/copy-preview', '/v1/study/trash/' + uuid, '/v1/study/folders/' + uuid, '/v1/study/folders/' + uuid + '/remove', '/v1/study/folders/' + uuid + '/sets', '/v1/study/folders/unfiled/sets', base + '/folder', '/v1/study/calendar/events/' + uuid, base, base + '/materials', base + '/materials/' + uuid.upper(), base + '/files', base + '/image-text', base + '/files/' + uuid + '/content',
                 '/v1/study/learning-memory/candidates/' + uuid,
                 base + '/generations', base + '/generations/' + uuid, base + '/generations/' + uuid + '/cancel', base + '/generations/' + uuid + '/retry',
                 base + '/chat/threads', base + '/chat/threads/' + uuid, base + '/chat/threads/' + uuid + '/messages',
                 base + '/chat/threads/' + uuid + '/messages/' + uuid + '/stop',
                 base + '/chat/threads/' + uuid + '/messages/' + uuid + '/retry',
                 base + '/chat/threads/' + uuid + '/messages/' + uuid + '/events',
                 base + '/flashcard-decks/' + uuid + '/review-queue',
                 base + '/flashcard-decks/' + uuid + '/review-sessions',
                 base + '/flashcard-decks/' + uuid + '/review-sessions/' + uuid,
                 base + '/flashcard-decks/' + uuid + '/review-sessions/' + uuid + '/actions',
                 base + '/flashcard-decks', base + '/flashcard-decks/' + uuid,
                 base + '/flashcard-decks/materialize', base + '/flashcard-decks/' + uuid + '/cards',
                 base + '/flashcard-decks/' + uuid + '/cards/' + uuid,
                 base + '/flashcard-decks/' + uuid + '/sessions',
                 base + '/flashcard-decks/' + uuid + '/sessions/' + uuid,
                 base + '/flashcard-decks/' + uuid + '/sessions/' + uuid + '/reviews',
                 base + '/plans',base + '/plans/' + uuid,base + '/plans/' + uuid + '/tasks',
                 base + '/plans/' + uuid + '/tasks/' + uuid,base + '/plans/' + uuid + '/tasks/' + uuid + '/evidence',base + '/planning-options',
                 base + '/notes',base + '/notes/' + uuid,
                 base + '/mistakes', base + '/mistakes/' + uuid + '/0',
                 base + '/mistake-reviews', base + '/mistake-reviews/' + uuid,
                 base + '/mistake-reviews/' + uuid + '/answers', base + '/mistake-reviews/' + uuid + '/submit',
                 base + '/quizzes', base + '/quizzes/' + uuid, base + '/quizzes/' + uuid + '/attempts',
                 base + '/quizzes/' + uuid + '/attempts/' + uuid,
                 base + '/quizzes/' + uuid + '/attempts/' + uuid + '/answers',
                 base + '/quizzes/' + uuid + '/attempts/' + uuid + '/submit',
                 '/v1/study/experiences/' + uuid, '/v1/study/experiences/' + uuid + '/restore',
                 base + '/materials/' + uuid + '/versions', base + '/materials/' + uuid + '/versions/1', base + '/materials/' + uuid + '/versions/2147483647/restore',
                 base + '/flashcard-favorites', base + '/flashcard-decks/' + uuid + '/cards/' + uuid + '/favorite',
                 base + '/plans/' + uuid + '/units', base + '/plans/' + uuid + '/units/' + uuid,
                 base + '/apps/' + uuid + '/builds', base + '/apps/' + uuid + '/builds/' + uuid,
                 base + '/apps/' + uuid + '/versions', base + '/apps/' + uuid + '/versions/1',
                 base + '/assignments/' + uuid + '/submissions', base + '/assignments/' + uuid + '/submissions/' + uuid,
                 base + '/slim-plans', base + '/slim-plans/' + uuid, base + '/slim-plans/' + uuid + '/save',
                 base + '/reading-builds', base + '/reading-builds/' + uuid, base + '/reading-builds/' + uuid + '/save',
                 base + '/games/' + uuid + '/match-sessions', base + '/games/' + uuid + '/match-sessions/' + uuid,
                 base + '/games/' + uuid + '/match-sessions/' + uuid + '/actions',
                 base + '/games/' + uuid + '/match-sessions/' + uuid + '/actions/' + uuid]
        valid.extend([base + '/courses', base + '/courses/' + uuid,
                      base + '/courses/' + uuid + '/confirm',
                      base + '/courses/' + uuid + '/versions/1/steps/D01'])
        valid.extend([base + '/courses/' + uuid + '/sessions',
                      base + '/lesson-sessions/' + uuid,
                      base + '/lesson-sessions/' + uuid + '/actions',
                      base + '/lesson-sessions/' + uuid + '/actions/' + uuid,
                      base + '/lesson-sessions/' + uuid + '/record'])
        valid.extend(course_paths)
        valid.extend(['/v1/study/knowledge-practices/' + uuid + '/start',
                      base + '/materials/' + uuid + '/knowledge',
                      base + '/materials/' + uuid + '/knowledge/courses'])
        valid.extend(['/v1/study/classroom-sessions/' + uuid + '/ai-turns',
                      '/v1/study/classroom-sessions/' + uuid + '/ai-turns/' + uuid,
                      *['/v1/study/classroom-sessions/' + uuid + '/ai-turns/' + uuid + '/' + action for action in ['apply','cancel','retry']]])
        valid.extend([base + '/lesson-preparations', base + '/lesson-preparations/' + uuid,
                      base + '/lesson-preparations/' + uuid + '/diagnostic',
                      base + '/lesson-preparations/' + uuid + '/build'])
        valid.extend([base + '/lesson-sessions/' + uuid + '/teaching-turns', base + '/lesson-sessions/' + uuid + '/teaching-turns/' + uuid, *[base + '/lesson-sessions/' + uuid + '/teaching-turns/' + uuid + '/' + action for action in ['cancel', 'retry', 'apply']]])
        matched = set()
        for path in valid:
            indices = [i for i, pattern in enumerate(patterns) if re.fullmatch(pattern, path)]
            self.assertEqual(len(indices), 1, path)
            matched.update(indices)
        self.assertEqual(matched, set(range(len(patterns))))

        for path in [base + '/', base + '/materials/', base + '/materials/' + uuid + '/extra',
                     '/v1/study/sets/not-a-uuid', '/v1/study/sets/' + uuid[:-1],
                     '/v1/study/classroom-sessions/not-a-uuid/native-player/launch',
                     *['/v1/study/classroom-sessions/' + uuid + '/' + suffix for suffix in (
                         'native-player', 'native-context', 'native-exposure', 'native-practice',
                         'native-player/launch/', 'native-player/launch/extra', 'native-player/Launch')],
                     '/v1/study/sets/' + uuid + 'f', '/v1/study/templates', '/v1/templates',
                     '/v1/study/sets/' + uuid.replace('-', ''), '/v1/study/sets/' + uuid.replace('3', 'g'),
                     '/v1/study/sets/' + uuid.replace('-4111-', '-0111-'),
                     '/v1/study/sets/' + uuid.replace('-8111-', '-7111-'),
                     base + '/files/' + uuid, base + '/files/content',
                     base + '/generations/', base + '/generations/not-a-uuid', base + '/generations/' + uuid + '/result',
                     base + '/generations/' + uuid + '/cancel/extra', '/v1/study/generation-usage/extra',
                     base + '/chat/threads/not-a-uuid', base + '/chat/threads/' + uuid + '/messages/' + uuid + '/events/extra',
                     base + '/flashcard-decks/', base + '/flashcard-decks/not-a-uuid',
                     base + '/flashcard-decks/materialize/extra', base + '/flashcard-decks/' + uuid + '/cards/not-a-uuid',
                     base + '/flashcard-decks/' + uuid + '/sessions/not-a-uuid',
                     base + '/flashcard-decks/' + uuid + '/sessions/' + uuid + '/reviews/extra',
                     base + '/mistakes/' + uuid + '/20',base + '/mistakes/' + uuid + '/-1',base + '/mistake-reviews/' + uuid + '/answers/extra',
                     base + '/quizzes/', base + '/quizzes/not-a-uuid', base + '/quizzes/' + uuid + '/attempts/not-a-uuid',
                     base + '/quizzes/' + uuid + '/attempts/' + uuid + '/answers/extra',
                     base + '/quizzes/' + uuid + '/attempts/' + uuid + '/submit/extra',
                     base + '/quizzes/' + uuid + '/answers',
                     '/v1/study/experiences/not-a-uuid', '/v1/study/experiences/' + uuid + '/restore/extra',
                     base + '/materials/' + uuid + '/versions/0', base + '/materials/' + uuid + '/versions/01',
                     base + '/materials/' + uuid + '/versions/-1', base + '/materials/' + uuid + '/versions/12345678901',
                     base + '/materials/' + uuid + '/versions/1/delete',
                     base + '/flashcard-favorites/extra', base + '/flashcard-decks/' + uuid + '/cards/' + uuid + '/favorite/extra',
                     base + '/plans/' + uuid + '/units/not-a-uuid', base + '/plans/' + uuid + '/units/' + uuid + '/delete',
                     base + '/apps/' + uuid + '/builds/not-a-uuid', base + '/apps/' + uuid + '/builds/' + uuid + '/retry',
                     base + '/apps/' + uuid + '/versions/0', base + '/apps/' + uuid + '/versions/01',
                     base + '/apps/' + uuid + '/versions/1/run', base + '/apps/' + uuid + '/source',
                     base + '/assignments/not-a-uuid/submissions', base + '/assignments/' + uuid + '/submissions/not-a-uuid',
                     base + '/assignments/' + uuid + '/submissions/' + uuid + '/submit', base + '/assignments/' + uuid + '/grade',
                     base + '/slim-plans/not-a-uuid', base + '/slim-plans/' + uuid + '/save/extra',
                     base + '/reading-builds/not-a-uuid', base + '/reading-builds/' + uuid + '/save/extra',
                     base + '/games/' + uuid + '/match-sessions/not-a-uuid',
                     base + '/games/' + uuid + '/match-sessions/' + uuid + '/actions/not-a-uuid',
                     base + '/games/' + uuid + '/match-sessions/' + uuid + '/actions/' + uuid + '/extra',
                     '/v1/study/review-center/extra', '/v1/study/review-center/decks/extra',
                     '/v1/study/admin', '/v1/planplan/apps/' + uuid,
                     base + '/courses/' + uuid + '/versions/0/steps/D01',
                     base + '/courses/' + uuid + '/versions/1/steps/R03',
                     base + '/courses/' + uuid + '/versions/1/steps/X01',
                     base + '/courses/not-a-uuid', base + '/courses/' + uuid + '/confirm/extra',
                     base + '/lesson-sessions/not-a-uuid',
                     base + '/lesson-sessions/' + uuid + '/actions/not-a-uuid',
                     base + '/lesson-sessions/' + uuid + '/record/extra',
                     base + '/lesson-sessions/' + uuid + '/teaching-turns/not-a-uuid',
                     base + '/lesson-sessions/' + uuid + '/teaching-turns/' + uuid + '/apply/extra',
                     base + '/lesson-sessions/' + uuid + '/teaching-turns/' + uuid + '/delete',
                     base + '/lesson-sessions/not-a-uuid/teaching-turns',
                     base + '/lesson-preparations/not-a-uuid',
                     base + '/lesson-preparations/' + uuid + '/build/extra',
                     base + '/lesson-preparations/' + uuid + '/confirm',
                     base + '/lesson-preparations/' + uuid + '/diagnostic/extra']:
            self.assertFalse(any(re.fullmatch(pattern, path) for pattern in patterns), path)
        self.assertEqual(locations.count('if ($request_method !~ ^(GET|POST)$) { return 405; }'), 28)
        self.assertEqual(locations.count('if ($request_method !~ ^(GET|PATCH)$) { return 405; }'), 12)
        self.assertEqual(locations.count('if ($request_method !~ ^(GET)$) { return 405; }'), 51)
        self.assertEqual(locations.count('if ($request_method !~ ^(POST)$) { return 405; }'), 43)
        self.assertEqual(locations.count('if ($request_method !~ ^(PATCH)$) { return 405; }'), 3)
        self.assertEqual(locations.count('if ($request_method !~ ^(GET|PATCH|DELETE)$) { return 405; }'), 1)
        self.assertEqual(locations.count('if ($request_method !~ ^(PUT|DELETE)$) { return 405; }'), 1)
        self.assertEqual(locations.count('proxy_pass http://127.0.0.1:8790;'), 139)
        self.assertIn('location = /v1/study/generation-usage {', locations)
        self.assertIn('location = /v1/study/model-call-usage {', locations)
        self.assertIn('location = /v1/study/learning-profile {', locations)
        self.assertIn('location = /v1/study/learner {', locations)
        self.assertIn('location = /v1/study/learning-events {', locations)
        self.assertIn('location = /v1/study/learning-memory/reset {', locations)
        self.assertNotIn('/internal/runtimes/',locations)
        self.assertIn('location = /v1/study/search {', locations)
        self.assertIn('location = /v1/study/folders {', locations)
        for path in ['settings', 'events', 'time-options', 'task-event', 'conflicts']:
            self.assertIn('location = /v1/study/calendar/' + path + ' {', locations)
        self.assertEqual(locations.count('client_max_body_size 8256k;'), 2)
        self.assertEqual(locations.count('client_max_body_size 32k;'), 17)
        self.assertEqual(locations.count('client_max_body_size 256k;'), 2)
        self.assertEqual(locations.count('client_max_body_size 512k;'), 2)
        self.assertEqual(locations.count('client_max_body_size 1k;'), 17)
        self.assertNotIn('client_max_body_size client_max_body_size', locations)
        self.assertNotIn('127.0.0.1:8789', locations)
        for directive in ['proxy_set_header Host $http_host;', 'proxy_set_header Origin $http_origin;',
                          'proxy_set_header X-CSRF-Token $http_x_csrf_token;',
                          'proxy_set_header X-PlanPlan-Expected-User $http_x_planplan_expected_user;',
                          'proxy_cache off;', 'proxy_no_cache 1;', 'proxy_next_upstream off;',
                          'proxy_hide_header Cache-Control;']:
            self.assertEqual(locations.count(directive), 139)

    def test_new_page_api_allowlist_matches_only_the_reviewed_methods_and_body_limits(self):
        uuid = '3f623e5a-1111-4111-8111-111111111111'
        base = '/v1/study/sets/' + uuid
        expected = {
            '/v1/study/learner': (['GET', 'PATCH'], '16k'),
            '/v1/study/knowledge-statuses': (['GET'], None),
            '/v1/study/knowledge-practices': (['GET'], None),
            '/v1/study/knowledge-practices/start': (['POST'], '2k'),
            '/v1/study/knowledge-practices/' + uuid + '/start': (['POST'], '2k'),
            base + '/materials/' + uuid + '/knowledge': (['GET'], None),
            base + '/materials/' + uuid + '/knowledge/courses': (['POST'], '2k'),
            '/v1/study/course-market': (['GET'], None),
            '/v1/study/course-market/compare-quantities-v1': (['GET'], None),
            '/v1/study/classroom-sessions': (['GET', 'POST'], '2k'),
            '/v1/study/classroom-sessions/' + uuid: (['GET'], None),
            '/v1/study/classroom-sessions/' + uuid + '/native-player/launch': (['GET'], '1k'),
            '/v1/study/classroom-sessions/' + uuid + '/actions': (['POST'], '16k'),
            '/v1/study/classroom-sessions/' + uuid + '/actions/' + uuid: (['GET'], None),
            '/v1/study/classroom-sessions/' + uuid + '/ai-turns': (['GET','POST'], '8k'),
            '/v1/study/classroom-sessions/' + uuid + '/ai-turns/' + uuid: (['GET'], None),
            **{'/v1/study/classroom-sessions/' + uuid + '/ai-turns/' + uuid + '/' + action: (['POST'], '1k') for action in ['apply','cancel','retry']},
            base + '/courses': (['GET', 'POST'], '16k'),
            base + '/courses/' + uuid: (['GET'], None),
            base + '/courses/' + uuid + '/confirm': (['POST'], '1k'),
            base + '/courses/' + uuid + '/versions/1/steps/D01': (['GET'], None),
            base + '/courses/' + uuid + '/sessions': (['POST'], '1k'),
            base + '/lesson-preparations': (['GET', 'POST'], '1k'),
            base + '/lesson-preparations/' + uuid: (['GET'], None),
            base + '/lesson-preparations/' + uuid + '/diagnostic': (['POST'], '1k'),
            base + '/lesson-preparations/' + uuid + '/build': (['POST'], '1k'),
            base + '/lesson-sessions/' + uuid: (['GET'], None),
            base + '/lesson-sessions/' + uuid + '/actions': (['POST'], '64k'),
            base + '/lesson-sessions/' + uuid + '/actions/' + uuid: (['GET'], None),
            base + '/lesson-sessions/' + uuid + '/record': (['GET'], None),
            base + '/lesson-sessions/' + uuid + '/teaching-turns': (['GET', 'POST'], '1k'),
            base + '/lesson-sessions/' + uuid + '/teaching-turns/' + uuid: (['GET'], None),
            **{base + '/lesson-sessions/' + uuid + '/teaching-turns/' + uuid + '/' + action: (['POST'], '1k') for action in ['cancel', 'retry', 'apply']},
            '/v1/study/review-center': (['GET'], None),
            '/v1/study/review-center/decks': (['GET'], None),
            base + '/image-text': (['POST'], '8256k'),
            base + '/slim-plans': (['GET', 'POST'], '16k'),
            base + '/slim-plans/' + uuid: (['GET'], None),
            base + '/slim-plans/' + uuid + '/save': (['POST'], '256'),
            base + '/reading-builds': (['GET', 'POST'], '16k'),
            base + '/reading-builds/' + uuid: (['GET'], None),
            base + '/reading-builds/' + uuid + '/save': (['POST'], '256'),
            base + '/games/' + uuid + '/match-sessions': (['GET', 'POST'], '16k'),
            base + '/games/' + uuid + '/match-sessions/' + uuid: (['GET'], None),
            base + '/games/' + uuid + '/match-sessions/' + uuid + '/actions': (['POST'], '16k'),
            base + '/games/' + uuid + '/match-sessions/' + uuid + '/actions/' + uuid: (['GET'], None),
            '/v1/study/experiences': (['GET', 'POST'], '512k'),
            '/v1/study/experiences/' + uuid: (['GET', 'PATCH', 'DELETE'], '512k'),
            '/v1/study/experiences/' + uuid + '/restore': (['POST'], None),
            base + '/materials/' + uuid + '/versions': (['GET'], None),
            base + '/materials/' + uuid + '/versions/1': (['GET'], None),
            base + '/materials/' + uuid + '/versions/1/restore': (['POST'], None),
            base + '/flashcard-favorites': (['GET'], None),
            base + '/flashcard-decks/' + uuid + '/cards/' + uuid + '/favorite': (['PUT', 'DELETE'], '1k'),
            base + '/plans/' + uuid + '/units': (['GET', 'POST'], '32k'),
            base + '/plans/' + uuid + '/units/' + uuid: (['PATCH'], '32k'),
            base + '/apps/' + uuid + '/builds': (['GET', 'POST'], None),
            base + '/apps/' + uuid + '/builds/' + uuid: (['GET'], None),
            base + '/apps/' + uuid + '/versions': (['GET', 'POST'], None),
            base + '/apps/' + uuid + '/versions/1': (['GET'], None),
            base + '/assignments/' + uuid + '/submissions': (['GET', 'POST'], '32k'),
            base + '/assignments/' + uuid + '/submissions/' + uuid: (['GET'], None),
        }
        locations = renderer.study_api_locations()
        blocks = re.findall(r'location (?:= (\S+)|~ "([^"]+)") \{\n(.*?)\n[ ]+\}', locations, re.S)
        for path, (methods, body_limit) in expected.items():
            matched = [body for exact, pattern, body in blocks if exact == path or pattern and re.fullmatch(pattern, path)]
            self.assertEqual(len(matched), 1, path)
            block = matched[0]
            allowed = re.search(r'if \(\$request_method !~ \^\(([^)]+)\)\$\)', block).group(1).split('|')
            self.assertEqual(allowed, methods, path)
            size = re.search(r'client_max_body_size (\S+);', block)
            self.assertEqual(size.group(1) if size else None, body_limit, path)
            self.assertIn('proxy_pass http://127.0.0.1:8790;', block)
            self.assertNotIn('127.0.0.1:8789', block)
        # The published review list and every generated proxy location must agree
        # in both directions, including exact methods rather than route counts only.
        used = set()
        for template, methods in renderer.STUDY_API_ROUTES.items():
            path = re.sub(r'\{([^}]+)\}', lambda match: '1' if match.group(1) == 'version' else 'D01' if match.group(1) == 'stepId' else '0' if match.group(1) == 'questionIndex' else 'compare-quantities-v1' if template.startswith('/v1/study/course-market/') else uuid, template)
            candidates = [(index, body) for index, (exact, pattern, body) in enumerate(blocks) if exact == path or pattern and re.fullmatch(pattern, path)]
            self.assertEqual(len(candidates), 1, template)
            index, block = candidates[0]
            self.assertEqual(re.search(r'if \(\$request_method !~ \^\(([^)]+)\)\$\)', block).group(1).split('|'), methods, template)
            used.add(index)
        self.assertEqual(used, set(range(len(blocks))))

    def test_knowledge_routes_do_not_open_status_writes_or_unreviewed_material_actions(self):
        locations = renderer.study_api_locations()
        blocks = re.findall(r'location (?:= (\S+)|~ "([^\"]+)") \{\n(.*?)\n[ ]+\}', locations, re.S)
        uuid = '3f623e5a-1111-4111-8111-111111111111'
        source = '/v1/study/sets/' + uuid + '/materials/' + uuid
        valid = {
            '/v1/study/knowledge-statuses': 'GET',
            '/v1/study/knowledge-practices': 'GET',
            '/v1/study/knowledge-practices/start': 'POST',
            '/v1/study/knowledge-practices/' + uuid.upper() + '/start': 'POST',
            source + '/knowledge': 'GET',
            source + '/knowledge/courses': 'POST',
        }
        for path, method in valid.items():
            matched = [body for exact, pattern, body in blocks if exact == path or pattern and re.fullmatch(pattern, path)]
            self.assertEqual(len(matched), 1, path)
            body = matched[0]
            self.assertIn('if ($request_method !~ ^(' + method + ')$) { return 405; }', body)
            if method == 'POST':
                self.assertIn('client_max_body_size 2k;', body)
            for header in ['proxy_set_header X-CSRF-Token $http_x_csrf_token;',
                           'proxy_set_header X-PlanPlan-Expected-User $http_x_planplan_expected_user;',
                           'proxy_next_upstream off;', 'proxy_cache off;']:
                self.assertIn(header, body, path)
        invalid = [
            '/v1/study/knowledge-statuses/' + uuid,
            '/v1/study/knowledge-statuses/mark',
            '/v1/study/knowledge-practices/' + uuid,
            '/v1/study/knowledge-practices/not-a-uuid/start',
            '/v1/study/knowledge-practices/start/extra',
            '/v1/study/knowledge-practices/' + uuid + '/start/extra',
            source + '/knowledge/mark', source + '/knowledge/courses/extra',
            source + '/knowledge/courses/' + uuid,
            '/v1/study/sets/not-a-uuid/materials/' + uuid + '/knowledge',
            '/v1/study/sets/' + uuid + '/materials/not-a-uuid/knowledge/courses',
        ]
        for path in invalid:
            self.assertFalse(any(exact == path or pattern and re.fullmatch(pattern, path) for exact, pattern, _ in blocks), path)

    def test_study_api_surgical_insertion_preserves_existing_config_and_guards_duplicates(self):
        original = '''server { server_name study.clyna.ai; }
server {
    server_name study.clyna.ai;
    root /custom/unchanged/current/web;
    # preserve this inspected configuration
    location ^~ /v1 { return 404; }
}
'''
        result = renderer.insert_study_api_locations(original)
        self.assertEqual(result.replace(renderer.study_api_locations() + '\n', '', 1), original)
        self.assertLess(result.index('location ^~ /v1/study/'), result.index('location ^~ /v1 {'))
        with self.assertRaises(ValueError):
            renderer.insert_study_api_locations(result)
        with self.assertRaises(ValueError):
            renderer.insert_study_api_locations(original.replace('study.clyna.ai', 'clyna.ai'))
        with self.assertRaises(ValueError):
            renderer.insert_study_api_locations(original.replace('    location ^~ /v1 { return 404; }', ''))

    def test_independent_backend_unit_checks_schema_and_constrains_service_resources(self):
        # Parse the deployed template, including repeated Environment entries.
        unit = configparser.ConfigParser(interpolation=None, strict=False)
        unit.read(DEPLOY / 'backend/studyc.service')
        service = unit['Service']
        self.assertEqual(service['User'], 'studyc')
        self.assertEqual(service['Group'], 'studyc')
        self.assertEqual(service['WorkingDirectory'], '/opt/studyc-api/current/server')
        self.assertEqual(service['EnvironmentFile'], '/etc/studyc/runtime.env')
        self.assertEqual(service['ExecStartPre'], '/usr/bin/node-24 dist/main.js check')
        self.assertEqual(service['ExecStart'], '/usr/bin/node-24 dist/main.js')
        self.assertEqual(service['Environment'], 'PORT=8790')
        self.assertEqual(service['MemoryMax'], '512M')
        self.assertEqual(service['MemorySwapMax'], '0')
        self.assertEqual(service['ProtectSystem'], 'strict')
        self.assertEqual(service['StateDirectory'], 'studyc')
        self.assertEqual(service['NoNewPrivileges'], 'true')
        self.assertEqual(service['InaccessiblePaths'], '/etc/planplan-web')
        self.assertEqual(service['LimitCORE'], '0')
        self.assertEqual(unit['Install']['WantedBy'], 'multi-user.target')
        self.assertNotIn('migrate', service['ExecStartPre'])
        self.assertNotIn('DATABASE_URL', (DEPLOY / 'backend/studyc.service').read_text())

    def test_failed_activation_restores_only_owned_configs_and_symlink(self):
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp).resolve()
            base = root / 'study'
            base.mkdir()
            previous = base / 'previous'
            previous.mkdir()
            release = base / 'next'
            release.mkdir()
            (base / 'current').symlink_to(previous)
            configs = root / 'nginx'
            configs.mkdir()
            (configs / 'clyna-study.conf').write_bytes(b'old-study-config')
            (configs / 'existing-clyna.conf').write_bytes(b'untouched-original')
            args = argparse.Namespace(release=release, rendered=root, nginx_conf_dir=configs, backup_root=root / 'backups', confirmed_host_review=True, origins_reviewed=True, nginx_bin='nginx', systemctl_bin='systemctl', curl_bin='curl')
            manifest = {'releaseSha256': 'f' * 64}
            new_configs = {'clyna-study.conf': b'new-study', 'clyna-planplan-alias.conf': b'new-alias'}
            def fake_atomic(path, data, **kwargs):
                path.write_bytes(data)
            with patch.object(activation, 'BASE', base), patch.object(activation.os, 'geteuid', return_value=0), patch.object(activation, 'check', return_value=(manifest, new_configs, str(previous))), patch.object(activation, 'command', return_value=b''), patch.object(activation, 'atomic_file', side_effect=fake_atomic), patch.object(activation, 'probes', side_effect=RuntimeError('synthetic probe failure')), patch.object(activation.time, 'sleep'), redirect_stdout(io.StringIO()):
                with self.assertRaises(RuntimeError):
                    activation.apply(args)
            self.assertEqual((configs / 'clyna-study.conf').read_bytes(), b'old-study-config')
            self.assertFalse((configs / 'clyna-planplan-alias.conf').exists())
            self.assertEqual((configs / 'existing-clyna.conf').read_bytes(), b'untouched-original')
            self.assertEqual((base / 'current').resolve(), previous.resolve())
            journal = json.loads(next((root / 'backups').glob('*/journal.json')).read_text())
            self.assertEqual(journal['state'], 'rolled-back')
            self.assertFalse(journal['databaseChanged'])

    def test_post_reload_gets_retry_until_workers_are_ready(self):
        with patch.object(activation, 'probes', side_effect=[RuntimeError('curl return code 60'), ValueError('old worker'), None]) as probe, patch.object(activation.time, 'sleep') as sleep:
            activation.wait_for_probes(argparse.Namespace(), {}, {})
        self.assertEqual(probe.call_count, 3)
        self.assertEqual(sleep.call_count, 2)
        self.assertTrue(all(call.args == (0.5,) for call in sleep.call_args_list))

    def test_post_reload_retry_is_bounded_and_error_propagates(self):
        with patch.object(activation, 'probes', side_effect=RuntimeError('curl return code 60')) as probe, patch.object(activation.time, 'sleep') as sleep:
            with self.assertRaisesRegex(RuntimeError, 'curl return code 60'):
                activation.wait_for_probes(argparse.Namespace(), {}, {})
        self.assertEqual(probe.call_count, 10)
        self.assertEqual(sleep.call_count, 9)


if __name__ == '__main__':
    unittest.main()
