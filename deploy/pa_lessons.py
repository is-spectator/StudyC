"""Independent, offline checks for the one public PA lesson selected by a reviewed registry."""
import base64
import hashlib
from html.parser import HTMLParser
import json
from pathlib import Path
import re
import struct


def _unique(pairs):
    result = dict(pairs)
    if len(result) != len(pairs):
        raise ValueError('Duplicate JSON field in PA release')
    return result


def _file(path: Path, limit: int) -> bytes:
    if (path.resolve(strict=True) != path or not path.is_file()
            or path.stat().st_nlink != 1 or not 0 < path.stat().st_size <= limit):
        raise ValueError('Expected bounded regular PA files without symlinks')
    return path.read_bytes()


class _Player(HTMLParser):
    """Read script bodies as raw text (including whitespace) as CSP does."""

    def __init__(self):
        super().__init__()
        self.scripts = []
        self.body = None

    def handle_starttag(self, tag, attrs):
        if any(name.startswith('on') for name, _ in attrs):
            raise ValueError('Inline event handlers are not supported')
        if tag == 'meta' and any(k == 'http-equiv' and (v or '').strip().lower() == 'refresh' for k, v in attrs):
            raise ValueError('Lesson pages cannot redirect')
        if tag == 'script':
            # The pinned exporter emits one data block, then the asset bundle
            # and the application module. Never grant hashes to arbitrary tags.
            expected = [[('type', 'application/json'), ('id', 'lesson-data')], [], [('type', 'module')]]
            if len(self.scripts) >= len(expected) or attrs != expected[len(self.scripts)]:
                raise ValueError('Unexpected PA lesson script tag')
            self.body = []

    def handle_data(self, data):
        if self.body is not None:
            self.body.append(data)

    def handle_endtag(self, tag):
        if tag == 'script':
            if not self.body:
                raise ValueError('Expected an inline script body')
            self.scripts.append(''.join(self.body))
            self.body = None


def _check_clip(src):
    # Only the pinned mono PCM representation can be embedded in this release.
    prefix = 'data:audio/wav;base64,'
    if not isinstance(src, str) or not src.startswith(prefix):
        raise ValueError('Missing embedded WAV clip')
    data = base64.b64decode(src[len(prefix):], validate=True)
    size = len(data)
    if (not 2444 <= size <= 2880044 or size % 2 or
            data[:44] != struct.pack('<4sI8sIHHIIHH4sI', b'RIFF', size - 8, b'WAVEfmt ',
                                     16, 1, 1, 24000, 48000, 2, 16, b'data', size - 44)):
        raise ValueError('Invalid PA lesson WAV data')


def _scripts(html: bytes) -> list[str]:
    player = _Player()
    player.feed(html.decode('utf-8').replace('\r\n', '\n').replace('\r', '\n'))
    player.close()
    if len(player.scripts) != 3 or player.body is not None or not all(s.strip() for s in player.scripts):
        raise ValueError('Missing or truncated PA lesson script')
    data = json.loads(player.scripts[0], object_pairs_hook=_unique)
    try:
        lesson = data['questions'][0]['lesson']
        for part in (lesson['course'], lesson):
            clips = part['narration']
            if not isinstance(clips, dict) or set(clips) != set('012345'):
                raise ValueError('Expected six clips per PA lesson part')
            for src in clips.values():
                _check_clip(src)
    except (IndexError, KeyError, TypeError):
        raise ValueError('Missing PA lesson narration') from None
    return ['sha256-' + base64.b64encode(hashlib.sha256(script.encode()).digest()).decode('ascii')
            for script in player.scripts[1:]]


def _selected(root: Path):
    registry = json.loads(_file(root / 'registry.json', 1024 * 1024), object_pairs_hook=_unique)
    if (not isinstance(registry, dict) or set(registry) != {'schemaVersion', 'current', 'releases'}
            or type(registry['schemaVersion']) is not int or registry['schemaVersion'] != 1
            or not isinstance(registry['releases'], list)):
        raise ValueError('Invalid PA lesson registry')
    current = registry['current']
    by_digest = {}
    versions = set()
    for item in registry['releases']:
        if not isinstance(item, dict):
            raise ValueError('Invalid PA release')
        sha, version = item.get('sha256'), item.get('version')
        if (not isinstance(sha, str) or not re.fullmatch('[0-9a-f]{64}', sha) or sha in by_digest
                or type(version) is not int or version < 1 or version in versions
                or item.get('status') not in ('approved', 'revoked')):
            raise ValueError('Invalid or ambiguous PA release')
        by_digest[sha] = item
        versions.add(version)
    if current is None:
        return None
    if not isinstance(current, str) or current not in by_digest or by_digest[current]['status'] != 'approved':
        raise ValueError('PA lesson is not approved')
    item = by_digest[current]
    review, audio = item.get('review'), item.get('audio')
    if not isinstance(review, dict) or not all(isinstance(review.get(k), str) and review[k].strip()
                                               for k in ('reviewer', 'approvedAt')):
        raise ValueError('Missing PA lesson approval')
    fingerprints = item.get('variationFingerprints')
    if (not re.fullmatch(r'[A-Za-z0-9][A-Za-z0-9_.-]{0,63}', review['reviewer'])
            or not re.fullmatch(r'\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z', review['approvedAt'])
            or item.get('courseId') != 'fraction-bottles' or type(item.get('courseVersion')) is not int
            or item.get('courseVersion') != 1 or item.get('trigger') != 'value_incorrect'
            or item.get('stepId') != 'fraction-bottles:transfer'
            or type(item.get('durationMs')) is not int or not 0 < item['durationMs'] <= 720000
            or not isinstance(fingerprints, list) or len(fingerprints) != 4
            or not all(isinstance(x, str) and re.fullmatch('[0-9a-f]{64}', x) for x in
                       [*fingerprints, item.get('planSha256'), item.get('playerSha256')])
            or len(set(fingerprints)) != 4 or not isinstance(item.get('compilerCommit'), str)
            or not re.fullmatch('[0-9a-f]{40}', item['compilerCommit'])):
        raise ValueError('Incomplete lesson provenance')
    common = {'provider': 'bailian', 'embedded': True, 'clips': 12}
    if (not isinstance(audio, dict) or audio.get('embedded') is not True or audio not in (
            dict(common, mode='sponsored'),
            dict(common, mode='direct', model='qwen-audio-3.1-tts-plus', voice='longanfengyue_v3.1'))):
        raise ValueError('Incomplete PA audio')
    # Same bounds as the release tool, independent of the course package.
    html = _file(root / current / 'index.html', 64 * 1024 * 1024)
    if hashlib.sha256(html).hexdigest() != current or _scripts(html) != item.get('scriptHashes'):
        raise ValueError('PA lesson content or script digest changed')
    return item


def lesson_location(directory: str | None) -> tuple[str, dict | None]:
    if not directory:
        return '', None
    root = Path(directory)
    if (not re.fullmatch(r'/[A-Za-z0-9_./-]+', directory) or root.resolve(strict=True) != root
            or root == Path('/') or not root.is_dir()):
        raise ValueError('Use a real, absolute PA release directory without symlinks')
    item = _selected(root)
    if item is None:
        return '', None
    sha = item['sha256']
    uri = f'/pa-lessons/{sha}/index.html'
    sources = ' '.join(f"'{digest}'" for digest in item['scriptHashes'])
    policy = (f"default-src 'none'; script-src {sources}; script-src-attr 'none'; style-src 'unsafe-inline'; "
              "font-src data:; img-src data:; media-src data:; connect-src 'none'; base-uri 'none'; "
              "form-action 'none'; frame-ancestors 'self'; sandbox allow-scripts allow-forms")
    # Exact match beats the prefix denial. Check the raw URI too, so query
    # parameters and noncanonical spellings cannot reach the approved file.
    location = f'''    location = {uri} {{
        if ($request_uri != "{uri}") {{ return 404; }}
        if ($request_method !~ ^(GET|HEAD)$) {{ return 405; }}
        alias {root}/{sha}/index.html;
        disable_symlinks on;
        default_type text/html;
        charset utf-8;
        etag off;
        max_ranges 0;
        if_modified_since off;
        add_header X-Content-Type-Options nosniff always;
        add_header Referrer-Policy no-referrer always;
        add_header X-Frame-Options SAMEORIGIN always;
        add_header Content-Security-Policy "{policy}" always;
        add_header Cache-Control "no-store" always;
    }}'''
    return location, {'root': str(root), 'current': sha, 'uri': uri, 'scriptHashes': item['scriptHashes']}


def check_mapping(config: str, review: dict | None) -> None:
    """Catch revoked, changed and superseded selections before installation."""
    present = config.count('location = /pa-lessons/')
    if review is None and present == 0:
        return
    if present != 1 or not isinstance(review, dict) or not isinstance(review.get('root'), str):
        raise ValueError('Missing or ambiguous PA lesson mapping')
    expected, selected = lesson_location(review['root'])
    if not selected or selected != review or expected not in config:
        raise ValueError('PA lesson selection changed since configuration review')
