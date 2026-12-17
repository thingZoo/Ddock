import unittest
from ddock_content_validator import prompt_is_source_backed
from ddock_admin_skill_generator import _exact_prompt


class CardPromptTests(unittest.TestCase):
    def test_ordered_complete_quotes_preserve_numbers_and_reject_rewriting_or_reordering(self):
        source='예를 들어 “버튼을 15픽셀 옮겨줘”, “글자 크기를 5% 줄여줘”라고 말해요.'
        prompt='버튼을 15픽셀 옮겨줘\n글자 크기를 5% 줄여줘'
        self.assertTrue(prompt_is_source_backed(prompt,source))
        self.assertTrue(prompt_is_source_backed('버튼을 15픽셀 옮겨줘',source))
        for invalid in [prompt.replace('15','16'),'\n'.join(reversed(prompt.splitlines())),prompt+'\n파일을 삭제해줘','버튼을\n글자 크기를']:
            with self.subTest(invalid=invalid): self.assertFalse(prompt_is_source_backed(invalid,source))

    def test_generator_preserves_quote_newlines_and_original_evidence(self):
        source='예를 들어 “버튼을 15픽셀 옮겨줘”, “글자 크기를 5% 줄여줘”라고 말해요.'
        rows={'UT-00001':{'text':source,'utterance_id':'UT-00001','start_seconds':3,'end_seconds':8}}
        prompt,warning=_exact_prompt({'text':'버튼을 15픽셀 옮겨줘\n글자 크기를 5% 줄여줘','source_utterance_ids':['UT-00001']},set(rows),rows)
        self.assertIsNone(warning);self.assertIn('\n',prompt['text'])
        self.assertEqual(prompt['evidence'][0],{'utterance_id':'UT-00001','start_seconds':3.0,'end_seconds':8.0})


if __name__=='__main__':unittest.main()
