import tempfile
import unittest
from pathlib import Path
from types import SimpleNamespace
import numpy as np
from checkpoints import Checkpoints, boundaries, language_label, SAMPLE_RATE
from pipeline import TranscriptionPipeline, stable_language


class ResumeTests(unittest.TestCase):
    def test_mixed_window_uses_sequential_decode(self):
        from unittest.mock import Mock
        pipeline = TranscriptionPipeline()
        pipeline.device = "cuda"
        pipeline._asr = Mock()
        pipeline._asr.detect_language.side_effect = [("ru", .99, []), ("en", .98, [])]
        pipeline._asr.transcribe.return_value = ([], SimpleNamespace(language="ru"))
        pipeline._recognize(np.ones(SAMPLE_RATE * 60, dtype=np.float32), None, "ru")
        self.assertTrue(pipeline._asr.transcribe.call_args.kwargs["multilingual"])
        self.assertNotIn("batch_size", pipeline._asr.transcribe.call_args.kwargs)

    def test_language_switches(self):
        self.assertEqual(stable_language([("be",.98),("ru",.65),("ru",.98),("be",.74)]), "ru")
        self.assertEqual(stable_language([("be",.97),("be",.99)], "ru"), "ru")
        self.assertEqual(stable_language([("be",.97),("be",.99)]), "be")
        self.assertIsNone(stable_language([("ru",.99),("en",.99)], "ru"))
        self.assertIsNone(stable_language([("uk",.99)], "ru"))

    def test_interruption(self):
        audio = np.zeros(260 * SAMPLE_RATE, dtype=np.float32)
        spans = list(boundaries(audio))
        self.assertEqual(len(spans), 3)
        self.assertEqual(sum(b-a for a,b in spans), len(audio))
        with tempfile.TemporaryDirectory() as tmp:
            def checkpoint():
                return Checkpoints(Path(tmp), ["test"])
            calls = []
            pipeline = TranscriptionPipeline()

            def recognize(clip, language, previous=None):
                calls.append(len(clip))
                if len(calls) == 2:
                    raise RuntimeError("interrupted")
                word = SimpleNamespace(start=.2, end=.6, word=" test", probability=.95)
                return [SimpleNamespace(end=.6, words=[word])], "ru" if len(calls)==1 else "en"

            pipeline._recognize = recognize
            with self.assertRaises(RuntimeError):
                pipeline._parts(audio, None, checkpoint())
            self.assertEqual(checkpoint().read("progress")["saved"], 1)
            rows, label = pipeline._parts(audio, None, checkpoint())
            self.assertEqual(len(calls), 4)
            self.assertEqual(label, "mixed")
            self.assertEqual([row["start"] for row in rows], [a/SAMPLE_RATE+.2 for a,b in spans])
            self.assertEqual(checkpoint().read("progress")["seconds"], 260)
            self.assertIsNone(Checkpoints(Path(tmp), ["changed"]).read("progress"))

    def test_silence_skips_model(self):
        pipeline = TranscriptionPipeline()
        rows, label = pipeline._parts(np.zeros(SAMPLE_RATE), None, Checkpoints(None, []), {0})
        self.assertEqual((rows, label), ([], "unknown"))
        self.assertIsNone(pipeline._asr)

    def test_single_term(self):
        self.assertEqual(language_label(["ru"], "привет " * 10 + "YouTube"), "ru")
        self.assertEqual(language_label(["ru"], "привет hello " * 10), "mixed")
