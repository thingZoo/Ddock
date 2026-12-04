import json
import tempfile
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch
from translation_transport_guard import recover_closed_marker_rows, translation_transport_guard


class TranslationTransportTests(unittest.TestCase):
    def test_admin_adapter_keeps_source_and_korean_baseline_path_unchanged(self):
        from ddock_youtube_admin_orchestrator import _default_preprocessor
        source = {"transcript": {"language_code": "ko", "items": [{"text": "원문", "start_seconds": 1}]}}
        parse = lambda text, ids: ({}, ids)
        generate = lambda *a, **kw: ''
        result = {"raw": "preserved", "provenance": {"start": 1}}
        core = SimpleNamespace(_parse_translation_text_v033=parse, _generate_local_llm_text_v033=generate, translation_required_for_source=lambda data: False)
        def build(data, **kwargs):
            self.assertIs(data, source)
            self.assertIs(core._parse_translation_text_v033, parse)
            self.assertFalse(kwargs['translate_foreign_to_korean'])
            return result
        core.build_preprocessing_draft = build
        with patch('ddock_youtube_admin_orchestrator._load_preprocessing_core', return_value=core):
            self.assertIs(_default_preprocessor(source, 'model', lambda stage: None), result)

    def test_closed_rows_survive_but_last_may_be_truncated(self):
        result = recover_closed_marker_rows('@@UT-00001@@ 설정을 열어요.\n@@UT-00002@@ 버튼을', ['UT-00001', 'UT-00002', 'UT-00003'])
        self.assertEqual(result, {'UT-00001': '설정을 열어요.'})

    def test_unknown_or_duplicate_ids_never_get_assigned(self):
        for text in ['@@UT-00001@@ 하나\n@@UT-00001@@ 둘', '@@UT-00001@@ 하나\n@@UT-99999@@ 둘']:
            self.assertEqual(recover_closed_marker_rows(text, ['UT-00001', 'UT-00002']), {})

    def test_no_id_or_only_unclosed_row_is_not_guessed(self):
        for text in ['첫 번째 번역\n두 번째 번역', '@@UT-00001@@ 끊긴 문장']:
            self.assertEqual(recover_closed_marker_rows(text, ['UT-00001', 'UT-00002']), {})

    def test_complete_baseline_result_is_returned_unchanged(self):
        complete = ({'UT-00001': '그대로 보존해요.'}, [])
        parse = lambda text, ids: complete
        generate = lambda *a, **kw: 'unchanged'
        core = SimpleNamespace(_parse_translation_text_v033=parse, _generate_local_llm_text_v033=generate)
        with translation_transport_guard(core):
            self.assertIs(core._parse_translation_text_v033('payload', ['UT-00001']), complete)
        self.assertIs(core._parse_translation_text_v033, parse)
        self.assertIs(core._generate_local_llm_text_v033, generate)

    def test_existing_partial_json_result_is_not_reinterpreted(self):
        partial = ({'UT-00001': '첫 행'}, ['UT-00002'])
        core = SimpleNamespace(_parse_translation_text_v033=lambda t, i: partial, _generate_local_llm_text_v033=lambda *a, **kw: '')
        with translation_transport_guard(core):
            self.assertIs(core._parse_translation_text_v033('{}', ['UT-00001', 'UT-00002']), partial)

    def test_failed_baseline_parser_can_retry_only_unclosed_and_missing_ids(self):
        ids = ['UT-00001', 'UT-00002', 'UT-00003']
        core = SimpleNamespace(_parse_translation_text_v033=lambda text, expected: ({}, expected), _generate_local_llm_text_v033=lambda *a, **kw: '')
        with translation_transport_guard(core):
            parsed, missing = core._parse_translation_text_v033('@@UT-00001@@ 원문 연결을 유지해요.\n@@UT-00002@@ 아직', ids)
        self.assertEqual(parsed, {'UT-00001': '원문 연결을 유지해요.'})
        self.assertEqual(missing, ['UT-00002', 'UT-00003'])

    def test_raw_responses_and_failure_summary_survive_and_wrappers_restore(self):
        parse = lambda t, ids: ({}, ids)
        generate = lambda *a, **kw: '@@UT-00001@@ 완료\n@@UT-00002@@ 미완'
        core = SimpleNamespace(_parse_translation_text_v033=parse, _generate_local_llm_text_v033=generate)
        with tempfile.TemporaryDirectory() as directory:
            with self.assertRaises(RuntimeError):
                with translation_transport_guard(core, Path(directory)):
                    text = core._generate_local_llm_text_v033('model', 'system', 'user', 100)
                    core._parse_translation_text_v033(text, ['UT-00001', 'UT-00002', 'UT-00003'])
                    raise RuntimeError('baseline validation still fails safely')
            saved = json.loads((Path(directory) / 'response-001.json').read_text())
            summary = json.loads((Path(directory) / 'summary.json').read_text())
            self.assertEqual(saved['response'], generate())
            self.assertEqual(summary['generation_calls'], 1)
            self.assertEqual(summary['recoveries'][0]['preserved_ids'], ['UT-00001'])
        self.assertIs(core._parse_translation_text_v033, parse)


if __name__ == '__main__':
    unittest.main()
