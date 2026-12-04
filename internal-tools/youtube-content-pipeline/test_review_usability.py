import unittest
from ddock_content_validator import _action_worthy_text, _PROMPT_CUE


class ReviewUsabilityTests(unittest.TestCase):
    def test_concrete_operations_are_not_hidden_by_reason_or_structure_words(self):
        for text in [
            '프로젝트를 기기에 빌드해두면 실행 상태를 볼 수 있어요.',
            '깊이 효과를 적용하고 배경 흐림을 조절했어요.',
            '저는 직접 만든 아이콘을 추가했기 때문에 설치한 앱처럼 보여요.',
            '화면 구조를 수정해요.',
        ]:
            with self.subTest(text=text): self.assertTrue(_action_worthy_text(text))

    def test_pure_concept_and_reason_still_fail(self):
        for text in ['구조와 원리의 차이를 설명해요.', '배경 효과의 정의와 의미예요.', '저장하는 과정이 중요한 이유를 설명해요.']:
            with self.subTest(text=text): self.assertFalse(_action_worthy_text(text))

    def test_spoken_quoted_instruction_has_prompt_cue_but_plain_narration_does_not(self):
        self.assertTrue(_PROMPT_CUE.search('예를 들어 “버튼을 왼쪽으로 옮겨줘”라고 말해요.'))
        self.assertFalse(_PROMPT_CUE.search('버튼의 이름과 모양을 비교했어요.'))


if __name__ == '__main__': unittest.main()
