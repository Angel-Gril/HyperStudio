import hashlib
import json
from pathlib import Path
import tempfile
import unittest

from build_review import build


def digest(content):
    return hashlib.sha256(content).hexdigest()


class ReviewTest(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.root = Path(folder.name)
        self.config = self.root / "project.json"
        self.output = self.root / "review" / "index.html"
        self.output.parent.mkdir()
        self.assets = self.root / "clips"
        self.assets.mkdir()
        for name, content in [
            ("a #1.mp4", b"video A"),
            ("b.mp4", b"video B"),
            ("picture.mp4", b"proxy"),
            ("mix.wav", b"mix"),
        ]:
            (self.assets / name).write_bytes(content)
        self.reference = dict(
            author="作者",
            title="参考片",
            url="https://example.org/video/1",
            sha256=digest(b"raw"),
            derivatives={digest(b"proxy"): "picture-proxy", digest(b"mix"): "mixed-audio"},
        )
        self.sources = [self.reference]
        group = dict(
            id="a",
            start=0,
            end=3000,
            title="开场",
            prompt="哪版交代清楚？",
            shots=["cut-1"],
            a="远景",
            b="近景",
            limit="能认出主体",
        )
        shot = dict(
            id="cut-1",
            timelineStartMs=0,
            timelineEndMs=3000,
            sourceStartMs=0,
            sourceEndMs=3000,
            purpose="展示主体",
        )
        self.data = dict(
            id="review-123",
            title="剪法比较",
            aFile="clips/a #1.mp4",
            bFile="clips/b.mp4",
            registry="registry.json",
            picture="clips/picture.mp4",
            mix="clips/mix.wav",
            groups=[group],
            manifest=dict(targetDurationMs=3000, segments=[shot]),
        )

    def render(self):
        self.config.write_text(json.dumps(self.data), encoding="utf8")
        (self.root / "registry.json").write_text(json.dumps(self.sources), encoding="utf8")
        build(self.config, self.output)
        html = self.output.read_text("utf8")
        payload = html.split('<script type="application/json" id="project">', 1)[1].split("</script>", 1)[0]
        return json.loads(payload)

    def test_renamed_proxy_and_mixed_audio_share_credit(self):
        data = self.render()
        self.assertEqual(data["credit"]["title"], "参考片")
        self.assertEqual(data["origins"]["picture"]["kind"], "picture-proxy")
        self.assertEqual(data["origins"]["mix"]["kind"], "mixed-audio")
        self.assertEqual(data["aFile"], "../clips/a%20%231.mp4")
        self.assertEqual(data["id"], "review-123")
        self.assertNotIn("registry", data)
        self.assertNotIn("picture.mp4", self.output.read_text("utf8"))

    def test_unknown_and_different_works_are_not_attributed_to_one_author(self):
        (self.assets / "mix.wav").write_bytes(b"new")
        data = self.render()
        self.assertNotIn("credit", data)
        self.assertEqual(data["origins"]["mix"]["kind"], "unverified")
        self.sources.append(
            dict(author="乙", title="另一部", url="https://example.org/video/2", sha256=digest(b"new"))
        )
        data = self.render()
        self.assertNotIn("credit", data)
        self.assertEqual(data["origins"]["mix"]["title"], "另一部")

    def test_match_uses_file_bytes_even_with_a_misleading_label(self):
        self.data["credit"] = {"author": "手工指定"}
        (self.assets / "picture.mp4").write_bytes(b"other")
        self.assertNotIn("credit", self.render())

    def test_untrusted_caption_cannot_end_project_script(self):
        text = "</script><script>alert(1)</script>"
        self.data["manifest"]["segments"][0]["purpose"] = text
        self.assertEqual(self.render()["manifest"]["segments"][0]["purpose"], text)
        self.assertNotIn(text, self.output.read_text("utf8"))

    def test_conflicting_registry_or_invalid_ranges_preserve_previous_page(self):
        self.render()
        original = self.output.read_bytes()
        self.sources.append(self.reference)
        with self.assertRaises(ValueError):
            self.render()
        self.sources.pop()
        self.data["groups"][0]["end"] = 4000
        with self.assertRaises(ValueError):
            self.render()
        self.assertEqual(original, self.output.read_bytes())

    def test_missing_files_do_not_replace_a_working_review(self):
        self.data["ending"] = dict(
            startMs=1500,
            revised="clips/b.mp4",
            excerpt="clips/a #1.mp4",
            originalNote="原版",
            revisedNote="重剪",
        )
        self.assertEqual(self.render()["ending"]["startMs"], 1500)
        original = self.output.read_bytes()
        self.data["ending"]["revised"] = "missing.mp4"
        with self.assertRaises(FileNotFoundError):
            self.render()
        self.assertEqual(original, self.output.read_bytes())

    def test_unknown_links_do_not_claim_a_verified_source(self):
        for key in ("registry", "picture", "mix"):
            del self.data[key]
        data = self.render()
        self.assertNotIn("credit", data)
        self.assertEqual(data["origins"]["picture"]["kind"], "unverified")
        self.assertEqual(data["manifest"]["subtitles"], [])

    def test_external_manifest_and_links_only_export_review_fields(self):
        manifest = self.data["manifest"]
        manifest["segments"][0]["decision"] = {"reason": "动作连贯", "private": "unused"}
        manifest["notes"] = "unused"
        (self.root / "cut.json").write_text(json.dumps(manifest), "utf8")
        self.data.update(manifest="cut.json", finalFile="clips/b.mp4", finalLabel="新版")
        self.data["groups"][0]["private"] = self.reference["localPath"] = "unused"
        data = self.render()
        self.assertEqual(data["finalFile"], "../clips/b.mp4")
        self.assertEqual(data["manifest"]["segments"][0]["decision"]["reason"], "动作连贯")
        self.assertNotIn("unused", self.output.read_text("utf8"))
        self.assertNotIn(str(self.root), self.output.read_text("utf8"))

    def test_wrong_shots_or_discontinuous_timeline_are_rejected(self):
        self.data["groups"][0]["shots"] = ["missing"]
        with self.assertRaises(ValueError):
            self.render()
        self.data["groups"][0]["shots"] = ["cut-1"]
        self.data["manifest"]["segments"][0]["timelineStartMs"] = 100
        with self.assertRaises(ValueError):
            self.render()

    def test_registry_cannot_inject_script_links_or_override_the_original(self):
        self.reference["url"] = "javascript:alert(1)"
        with self.assertRaises(ValueError):
            self.render()
        self.reference["url"] = "https://example.org/video/1"
        self.reference["derivatives"][self.reference["sha256"]] = "mixed-audio"
        with self.assertRaises(ValueError):
            self.render()

    def test_filenames_and_unicode_are_escaped_without_changing_the_links(self):
        name = "审片 #100%.mp4"
        (self.assets / name).write_bytes(b"new video")
        self.data["aFile"] = "clips/" + name
        self.assertEqual(self.render()["aFile"], "../clips/%E5%AE%A1%E7%89%87%20%23100%25.mp4")

    def test_invalid_group_or_subtitle_cannot_replace_existing_review(self):
        self.render()
        original = self.output.read_bytes()
        groups = self.data["groups"]
        self.data["groups"] = []
        with self.assertRaises(ValueError):
            self.render()
        self.data["groups"] = groups
        self.data["manifest"]["subtitles"] = [
            dict(startMs=0, endMs=2000, text="前一句"),
            dict(startMs=1900, endMs=3000, text="后一句"),
        ]
        with self.assertRaises(ValueError):
            self.render()
        self.assertEqual(original, self.output.read_bytes())

    def test_html_output_required_before_writing(self):
        self.output = self.assets / "unrelated.mp4"
        self.output.write_bytes(b"keep me")
        with self.assertRaises(ValueError):
            self.render()
        self.assertEqual(self.output.read_bytes(), b"keep me")


if __name__ == "__main__":
    unittest.main()
