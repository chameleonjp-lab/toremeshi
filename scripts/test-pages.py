"""Exercise the publish boundary without changing the game or calling Supabase."""
import hashlib
import importlib.util
import json
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

spec = importlib.util.spec_from_file_location('prepare_pages', Path(__file__).with_name('prepare-pages.py'))
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)

class PublicationBoundaryTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.root = Path(self.temp.name)
        (self.root / 'scripts').mkdir()
        (self.root / 'scripts/pages-files.json').write_text(json.dumps({'required':['index.html']}))
        (self.root / 'index.html').write_text('<!doctype html><title>Test</title><script>const x=1;</script>')
        module.ROOT = self.root
        module.OUT = self.root / '_site'
    def tearDown(self):
        self.temp.cleanup()
    def build(self):
        with patch.object(module.subprocess, 'check_output', return_value='a'*40):
            module.validate_and_stage()
    def test_only_explicit_runtime_files_are_published(self):
        (self.root / 'private.env').write_text('never publish')
        self.build()
        self.assertEqual({x.name for x in module.OUT.iterdir()}, {'index.html','.nojekyll','build-info.json'})
    def test_missing_linked_asset_prevents_publication(self):
        (self.root / 'index.html').write_text('<script src="missing.js"></script>')
        with self.assertRaises(ValueError): self.build()
        self.assertFalse(module.OUT.exists())
    def test_syntax_error_prevents_publication(self):
        (self.root / 'index.html').write_text('<script>const x = ;</script>')
        with self.assertRaises(module.subprocess.CalledProcessError): self.build()
        self.assertFalse(module.OUT.exists())
    def test_invalid_importmap_prevents_publication(self):
        (self.root / 'index.html').write_text('<script type="importmap">{oops}</script>')
        with self.assertRaises(json.JSONDecodeError): self.build()
        self.assertFalse(module.OUT.exists())
    def test_private_file_is_not_allowed_in_manifest(self):
        (self.root / 'scripts/pages-files.json').write_text(json.dumps({'required':['index.html','.env']}))
        (self.root / '.env').write_text('secret')
        with self.assertRaises(ValueError): self.build()
    def test_mjs_runtime_is_validated_and_staged(self):
        (self.root / 'module.mjs').write_text('export const x=1;')
        (self.root / 'scripts/pages-files.json').write_text(json.dumps({'required':['index.html','module.mjs']}))
        self.build()
        self.assertTrue((module.OUT / 'module.mjs').is_file())
    def test_mjs_syntax_error_prevents_publication(self):
        (self.root / 'module.mjs').write_text('export const x=;')
        (self.root / 'scripts/pages-files.json').write_text(json.dumps({'required':['index.html','module.mjs']}))
        with self.assertRaises(module.subprocess.CalledProcessError): self.build()
    def test_secret_marker_prevents_publication(self):
        (self.root / 'index.html').write_text('<script>const key="sb_secret_test";</script>')
        with self.assertRaises(ValueError): self.build()

    def test_build_info_hashes_match_staged_runtime_files(self):
        (self.root / 'module.mjs').write_text('export const x=1;')
        (self.root / 'scripts/pages-files.json').write_text(json.dumps({'required':['index.html','module.mjs']}))
        self.build()
        info = json.loads((module.OUT / 'build-info.json').read_text())
        self.assertEqual(info['commit'], 'a'*40)
        self.assertEqual(set(info['files']), {'index.html','module.mjs'})
        for name in ('index.html','module.mjs'):
            self.assertEqual(info['files'][name], hashlib.sha256((module.OUT / name).read_bytes()).hexdigest())

    def test_source_change_during_copy_prevents_publication_receipt(self):
        copyfile = module.shutil.copyfile
        def change_source(source, dest):
            result = copyfile(source, dest)
            source.write_bytes(source.read_bytes().replace(b'x=1', b'x=2'))
            return result
        with patch.object(module.shutil, 'copyfile', side_effect=change_source):
            with self.assertRaisesRegex(ValueError, 'staged runtime file differs from source'):
                self.build()
        self.assertFalse((module.OUT / 'build-info.json').exists())
        self.assertFalse((module.OUT / '.nojekyll').exists())

    def test_corrupt_staged_copy_prevents_publication_receipt(self):
        copyfile = module.shutil.copyfile
        def corrupt_destination(source, dest):
            result = copyfile(source, dest)
            dest.write_bytes(dest.read_bytes().replace(b'x=1', b'x=2'))
            return result
        with patch.object(module.shutil, 'copyfile', side_effect=corrupt_destination):
            with self.assertRaisesRegex(ValueError, 'staged runtime file differs from source'):
                self.build()
        self.assertFalse((module.OUT / 'build-info.json').exists())
        self.assertFalse((module.OUT / '.nojekyll').exists())

    def test_staged_read_failure_prevents_publication_receipt(self):
        read_bytes = Path.read_bytes
        def fail_staged_read(path):
            if path == module.OUT / 'index.html':
                raise OSError('synthetic staged read failure')
            return read_bytes(path)
        with patch.object(Path, 'read_bytes', autospec=True, side_effect=fail_staged_read):
            with self.assertRaisesRegex(OSError, 'synthetic staged read failure'):
                self.build()
        self.assertFalse((module.OUT / 'build-info.json').exists())
        self.assertFalse((module.OUT / '.nojekyll').exists())

if __name__ == '__main__':
    unittest.main()
