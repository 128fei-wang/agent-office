#!/usr/bin/env python3
"""Guard the published promo: it must stay a playable video *with* sound.

The first promo was a silent, video-only MP4. These checks read the MP4 atoms
directly (no ffmpeg dependency) so CI catches a replacement that drops the AAC
track or loses fast-start ordering before it reaches the README.
"""
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
VIDEO = ROOT / "docs" / "media" / "agent-office-10s.mp4"
POSTER = ROOT / "docs" / "media" / "agent-office-10s-poster.jpg"


class PromoMediaTest(unittest.TestCase):
    def test_mp4_has_video_and_audio_tracks(self):
        data = VIDEO.read_bytes()
        self.assertIn(b"ftyp", data[:64])
        self.assertIn(b"avc1", data)
        self.assertIn(b"mp4a", data)
        self.assertGreater(len(data), 1_000_000)

    def test_mp4_is_fast_start(self):
        data = VIDEO.read_bytes()
        # moov before mdat lets the browser start playback before the full file
        # downloads, which matters for the Pages-hosted README preview.
        self.assertLess(data.find(b"moov"), data.find(b"mdat"))

    def test_poster_is_a_usable_jpeg(self):
        data = POSTER.read_bytes()
        self.assertTrue(data.startswith(b"\xff\xd8"))
        self.assertTrue(data.endswith(b"\xff\xd9"))
        self.assertGreater(len(data), 20_000)

    def test_readmes_link_the_promo(self):
        for name in ("README.md", "README.en.md"):
            text = (ROOT / name).read_text(encoding="utf-8")
            self.assertIn("docs/media/agent-office-10s.mp4", text)
            self.assertIn("docs/media/agent-office-10s-poster.jpg", text)


if __name__ == "__main__":
    unittest.main()
