import unittest

import numpy as np

from diarization import SAMPLE_RATE, SpeakerTimeline, Turn, bridge_missing_words, build_turns, cluster_embeddings, speech_windows, stabilize


class DiarizationTests(unittest.TestCase):
    def test_sentence_boundary_preserves_short_reply(self):
        from diarization import align_sentences
        words = [dict(word=text, speaker=voice, start=i*.3, end=(i+1)*.3)
                 for i,(text,voice) in enumerate([("Первый","A"),("камень","A"),("положен.","B"),
                                                  ("Да.","B"),("Когда",None),("вы","A")])]
        align_sentences(words)
        self.assertEqual([w["speaker"] for w in words], ["A","A","A","B","A","A"])

    def test_stable_speakers_weak_island_and_clear_interjection(self):
        windows = speech_windows([{"start": 0, "end": 40*SAMPLE_RATE}])
        labels = [0]*30+[1]*(len(windows)-30)
        vectors = np.eye(2)[labels]
        labels[7] = labels[18] = 1
        vectors[7] = [.65,.76]
        vectors[18] = [.1,.99]
        result = stabilize(windows,vectors,labels,.38)
        self.assertEqual(result[7],0)
        self.assertEqual(result[18],1)

    def test_short_gap_requires_matching_voice_and_continuous_phrase(self):
        for before, after, end, expected in [("столом", "A", .6, "A"), ("Да.", "A", .6, None),
                                             ("он", "B", .6, None), ("ты", "A", 2, None)]:
            words = [dict(word=before, speaker="A", start=0, end=.3),
                     dict(word=" и", speaker=None, start=.3, end=.5),
                     dict(word=" я", speaker=after, start=end, end=end+.2)]
            bridge_missing_words(words)
            self.assertEqual(words[1]["speaker"], expected)

    def test_weak_outlier_near_one_speaker_and_distinct_reply(self):
        windows = speech_windows([{"start": 0, "end": 11*SAMPLE_RATE}])
        labels = [0]*len(windows)
        vectors = np.tile([1.,0.], (len(labels),1))
        labels[3], labels[10] = 1, 2
        vectors[3], vectors[10] = [.36,.93], [0.,1.]
        result = stabilize(windows, vectors, labels, .38)
        self.assertEqual(result[3], 0)
        self.assertEqual(result[10], 2)

    def test_isolated_padded_burst_does_not_create_new_voice(self):
        windows = speech_windows([{"start": 0, "end": 10*SAMPLE_RATE},
                                  {"start": 11*SAMPLE_RATE, "end": 11*SAMPLE_RATE+4200}])
        labels = [0]*(len(windows)-1) + [1]
        vectors = np.tile([1.,0.], (len(labels),1))
        vectors[-1] = [0.,1.]
        turns = build_turns(windows, stabilize(windows, vectors, labels, .38))
        self.assertEqual(turns, [Turn(0, 10, "SPEAKER_00")])

    def test_returning_voice_keeps_its_label_without_a_speaker_count(self):
        embeddings = np.array([[1.0, 0.05], [0.03, 1.0], [1.0, 0.02], [0.07, 1.0]])
        self.assertEqual(cluster_embeddings(embeddings, 0.38), [0, 1, 0, 1])

    def test_sliding_windows_keep_start_and_end_of_each_speech_region(self):
        regions = [{"start": SAMPLE_RATE, "end": 4 * SAMPLE_RATE}, {"start": 5 * SAMPLE_RATE, "end": 5 * SAMPLE_RATE + 10}]
        windows = speech_windows(regions)
        self.assertEqual(build_turns(windows, [0] * len(windows)), [
            Turn(1, 4, "SPEAKER_00"), Turn(5, 5 + 10 / SAMPLE_RATE, "SPEAKER_00"),
        ])

    def test_assignment_leaves_uncertain_boundaries_and_silence_unlabelled(self):
        timeline = SpeakerTimeline([Turn(0, 3, "SPEAKER_00"), Turn(3, 5, "SPEAKER_01")])
        self.assertEqual(timeline.speaker_at(2, 2.5), "SPEAKER_00")
        self.assertEqual(timeline.speaker_at(3.0, 3.0), "SPEAKER_01")
        self.assertIsNone(timeline.speaker_at(2.8, 3.2))
        self.assertIsNone(timeline.speaker_at(6, 8))
