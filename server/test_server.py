"""python -m unittest: проверки без моделей и сети."""
import unittest
from unittest.mock import patch

import numpy as np

import names
import stt


def w(t, a, b, s):
    return dict(word=t, start=a, end=b, speaker=s)


class Lines(unittest.TestCase):
    def test_split_by_voice_and_pause(self):
        seg = dict(start=0, end=6, text="", words=[w("Привет,", 0, .4, "S0"), w("Рик.", .45, .9, "S0"), w("Чего?", 1, 1.6, "S1"), w("Идём.", 4, 4.5, "S1")])
        got = [(l["spk"], l["text"]) for l in stt.lines_from_words([seg])]
        self.assertEqual(got, [("S0", "Привет, Рик."), ("S1", "Чего?"), ("S1", "Идём.")])

    def test_stray_word(self):
        seg = dict(start=0, end=2, text="", words=[w("Я", 0, .3, "S0"), w("не", .35, .5, "S1"), w("знаю", .55, 1, "S0")])
        self.assertEqual([(l["spk"], l["text"]) for l in stt.lines_from_words([seg])], [("S0", "Я не знаю")])

    def test_cut_in_silence(self):
        pcm = np.full(16000 * 1300, 5000, np.int16)
        pcm[16000 * 607:16000 * 608] = 0
        c = stt.quiet_cuts(pcm, 16000)
        self.assertTrue(607 <= c[1] <= 608)


class Names(unittest.TestCase):
    def test_no_numbers(self):
        for bad in ("Персонаж 1", "SPEAKER_00", "Голос А", "Неизвестный", "?", None, "null"):
            self.assertIsNone(names.clean(bad), bad)
        self.assertEqual(names.clean(" «Морти» "), "Морти")

    def test_by_voices_and_fallback(self):
        ls = [dict(t0=0, t1=1, text="Морти, пошли!", spk="SPEAKER_00"), dict(t0=1, t1=2, text="Рик, подожди.", spk="SPEAKER_01"),
              dict(t0=3, t1=4, text="С вас десять рублей, молодой человек", spk="SPEAKER_02"), dict(t0=5, t1=6, text="Ладно.", spk="SPEAKER_00")]
        ans = {"voices": {"A": {"name": "Рик", "why": "к нему обращаются"}, "B": {"name": "Морти"}, "C": {"name": "Персонаж 3"}}}
        with patch("names.ask", return_value=ans), patch("config.llm_ready", return_value=True):
            names.name_lines(ls, "Рик и Морти", None, lambda *a: None)
        self.assertEqual([l["name"] for l in ls], ["Рик", "Морти", "Кто сказал «С вас десять…»", "Рик"])

    def test_llm_down(self):
        ls = [dict(t0=0, t1=1, text="Эй", spk=None)]
        with patch("names.ask", side_effect=RuntimeError("500")), patch("config.llm_ready", return_value=True):
            notes = names.name_lines(ls, "", None, lambda *a: None)
        self.assertEqual((ls[0]["name"], len(notes)), ("Без имени", 1))


if __name__ == "__main__":
    unittest.main()
