import json
import tempfile
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch
from preprocessing_checkpoints import checkpoint_key, load_checkpoint, write_checkpoint
from translation_transport_guard import translation_transport_guard
from ddock_youtube_admin_orchestrator import run_youtube_to_admin_draft, OrchestrationError
from test_ddock_youtube_admin_orchestrator import SOURCE_URL, collection_fixture, preprocessing_fixture, review_fixture, screenshot_fixture


class CheckpointTests(unittest.TestCase):
    def prepare(self, root):
        collection = collection_fixture()
        key = checkpoint_key(collection, 'fixture-model')
        (root / '01_collection.json').write_text(json.dumps(collection))
        (root / '02_preprocessed.json').write_text(json.dumps(preprocessing_fixture()))
        write_checkpoint(root, key, completed=True)
        return collection, key

    def test_full_checkpoint_preserves_all_values_and_rejects_changed_source_model_or_result(self):
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            collection, key = self.prepare(root)
            self.assertEqual(load_checkpoint(root, key), preprocessing_fixture())
            self.assertIsNone(load_checkpoint(root, {**key, 'model': 'different'}))
            self.assertIsNone(load_checkpoint(root, {**key, 'runtime_sha256': 'changed'}))
            (root / '01_collection.json').write_text(json.dumps({**collection, 'collected_at': 'different'}))
            self.assertIsNone(load_checkpoint(root, key))
            (root / '01_collection.json').write_text(json.dumps(collection))
            (root / '02_preprocessed.json').write_text('{}')
            self.assertIsNone(load_checkpoint(root, key))

    def test_exact_response_can_be_replayed_but_prompt_namespace_and_hash_changes_miss(self):
        generated = []
        def generate(*args, **kwargs):
            generated.append(args)
            return '@@UT-00001@@ 설정을 열어요.'
        core = SimpleNamespace(_generate_local_llm_text_v033=generate, _parse_translation_text_v033=lambda text, ids: ({ids[0]: text}, []))
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp); prior = root / 'old'; new = root / 'new'
            request = ('model', 'system', 'exact source and IDs', 100)
            with translation_transport_guard(core, prior, cache_namespace='same-runtime-source'):
                original = core._generate_local_llm_text_v033(*request)
            with translation_transport_guard(core, new, resume_dir=prior, cache_namespace='same-runtime-source'):
                self.assertEqual(core._generate_local_llm_text_v033(*request), original)
            self.assertEqual(len(generated), 1)
            summary = json.loads((new / 'summary.json').read_text())
            self.assertEqual(summary['generation_calls'], 0)
            self.assertEqual(summary['reused_responses'], 1)
            with translation_transport_guard(core, None, resume_dir=prior, cache_namespace='different-runtime'):
                core._generate_local_llm_text_v033(*request)
            self.assertEqual(len(generated), 2)
            with translation_transport_guard(core, None, resume_dir=prior, cache_namespace='same-runtime-source'):
                core._generate_local_llm_text_v033('model', 'system', 'different source', 100)
            self.assertEqual(len(generated), 3)
            record = json.loads((prior / 'response-001.json').read_text()); record['response'] = 'tampered'
            (prior / 'response-001.json').write_text(json.dumps(record))
            with translation_transport_guard(core, None, resume_dir=prior, cache_namespace='same-runtime-source'):
                core._generate_local_llm_text_v033(*request)
            self.assertEqual(len(generated), 4)

    def test_resume_failed_curation_reuses_preprocessing_without_collecting_or_generating_again(self):
        with tempfile.TemporaryDirectory() as temp:
            old = Path(temp) / 'old-run'; new = Path(temp) / 'new-run'
            with self.assertRaises(OrchestrationError):
                run_youtube_to_admin_draft(SOURCE_URL, old, youtube_api_key='fixture-key', collector=lambda *a: collection_fixture(), preprocessor=lambda *a: preprocessing_fixture(), generator=lambda *a: (_ for _ in ()).throw(RuntimeError('curation interrupted')))
            old_bytes = (old / '02_preprocessed.json').read_bytes()
            def forbidden(*args):
                raise AssertionError('Expensive completed work must not run again')
            result = run_youtube_to_admin_draft(SOURCE_URL, new, youtube_api_key='', resume_from=old, collector=forbidden, preprocessor=forbidden, generator=lambda *a: review_fixture(), screenshot_generator=screenshot_fixture)
            manifest = json.loads((new / 'run_manifest.json').read_text())
            self.assertTrue(manifest['preprocessing_cache_hit'])
            self.assertFalse(manifest['source_acquisition_network_used'])
            self.assertEqual(manifest['preprocessing_model_calls'], 0)
            self.assertEqual((old / '02_preprocessed.json').read_bytes(), old_bytes)
            self.assertEqual(json.loads((new / '02_preprocessed.json').read_text()), preprocessing_fixture())
            self.assertEqual(result['source']['video_id'], collection_fixture()['metadata']['video_id'])

    def test_failed_preprocessing_retries_last_two_responses_instead_of_freezing_failure(self):
        calls = []
        def generate(*args, **kwargs):
            calls.append(args)
            return 'translated'
        core = SimpleNamespace(_generate_local_llm_text_v033=generate, _parse_translation_text_v033=lambda *a: ({}, []))
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp); prior = root / 'old' / '02_translation_transport'
            with translation_transport_guard(core, prior, cache_namespace='exact'):
                for index in range(3): core._generate_local_llm_text_v033('model', 'system', str(index), 100)
            (prior.parent / 'run_manifest.json').write_text(json.dumps({'status': 'FAILED', 'error_stage': 'PREPROCESSING'}))
            calls.clear()
            with translation_transport_guard(core, root / 'new', resume_dir=prior, cache_namespace='exact'):
                for index in range(3): core._generate_local_llm_text_v033('model', 'system', str(index), 100)
            self.assertEqual([args[2] for args in calls], ['1', '2'])

    def test_checkpoint_storage_failure_keeps_generation_and_progress_working(self):
        def preprocess(collection, model, progress):
            progress({'event': 'stage_start', 'stage': '정밀 번역', 'batch_index': 2, 'total_batches': 3, 'private_prompt': 'not progress data'})
            return preprocessing_fixture()
        with tempfile.TemporaryDirectory() as temp, patch('ddock_youtube_admin_orchestrator.write_checkpoint', side_effect=OSError('disk unavailable')):
            root = Path(temp) / 'run'
            run_youtube_to_admin_draft(SOURCE_URL, root, youtube_api_key='fixture', collector=lambda *a: collection_fixture(), preprocessor=preprocess, generator=lambda *a: review_fixture(), screenshot_generator=screenshot_fixture)
            manifest = json.loads((root / 'run_manifest.json').read_text())
            self.assertIn(manifest['status'], ['COMPLETED', 'COMPLETED_WITH_REVIEW'])
            self.assertEqual(manifest['preprocessing_progress']['batch_index'], 2)
            self.assertNotIn('private_prompt', manifest['preprocessing_progress'])
            self.assertTrue((root / '02_preprocessed.json').exists())

    def test_unserializable_optional_cache_request_does_not_block_original_generator(self):
        core = SimpleNamespace(_generate_local_llm_text_v033=lambda *a: 'original output', _parse_translation_text_v033=lambda *a: ({}, []))
        with translation_transport_guard(core, cache_namespace='optional'):
            self.assertEqual(core._generate_local_llm_text_v033(object()), 'original output')


if __name__ == '__main__':
    unittest.main()
