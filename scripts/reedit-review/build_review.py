"""Build an offline A/B review page from local renders and a reedit manifest."""

import argparse
import hashlib
import json
import os
from pathlib import Path
import re
import tempfile
from urllib.parse import quote, urlsplit


HERE = Path(__file__).resolve().parent


def read_json(path):
    return json.loads(path.read_text(encoding="utf-8-sig"))


def labels(record, *keys):
    result = {}
    for key in keys:
        value = record.get(key)
        if not isinstance(value, str) or not value.strip():
            raise ValueError(f"缺少有效的 {key}")
        result[key] = value
    return result


def reference_index(entries):
    """Index each file once. A derivative retains the upstream work's SHA-256."""
    index = {}
    for entry in entries:
        source = labels(entry, "author", "title", "url", "sha256")
        url = urlsplit(source["url"])
        if url.scheme != "https" or not url.hostname or url.username is not None:
            raise ValueError("参考片链接应为公开的 HTTPS 地址")
        source["sha256"] = source["sha256"].lower()
        hashes = [(source["sha256"], "reference-edit"), *entry.get("derivatives", {}).items()]
        for digest, kind in hashes:
            digest = digest.lower()
            if not re.fullmatch(r"[0-9a-f]{64}", digest) or digest in index:
                raise ValueError(f"无效或重复登记的素材指纹 {digest}")
            if not isinstance(kind, str) or not kind.strip() or kind == "unverified":
                raise ValueError("素材类型无效")
            index[digest] = {**source, "kind": kind, "fileSha256": digest}
    return index


def identify(path, index):
    with path.open("rb") as stream:
        digest = hashlib.file_digest(stream, "sha256").hexdigest()
    return index.get(digest, {"kind": "unverified", "fileSha256": digest})


def interval(record, start_key, end_key, limit):
    start, end = record.get(start_key), record.get(end_key)
    if type(start) is not int or type(end) is not int or not 0 <= start < end <= limit:
        raise ValueError(f"无效区间 {start_key}={start}, {end_key}={end}")
    return {start_key: start, end_key: end}


def review_manifest(manifest):
    duration = manifest["targetDurationMs"]
    source_duration = manifest.get("sourceDurationMs", float("inf"))
    if type(duration) is not int or duration <= 0:
        raise ValueError("成片时长应为正整数毫秒")
    if "sourceDurationMs" in manifest and (type(source_duration) is not int or source_duration <= 0):
        raise ValueError("素材时长应为正整数毫秒")
    segments = []
    ids = set()
    cursor = 0
    for raw in manifest["segments"]:
        shot = labels(raw, "id", "purpose")
        shot.update(interval(raw, "timelineStartMs", "timelineEndMs", duration))
        shot.update(interval(raw, "sourceStartMs", "sourceEndMs", source_duration))
        if shot["id"] in ids or shot["timelineStartMs"] != cursor:
            raise ValueError("镜头 ID 重复或时间线不连续")
        if shot["timelineEndMs"] - cursor != shot["sourceEndMs"] - shot["sourceStartMs"]:
            raise ValueError("镜头与素材区间时长不匹配")
        if "decision" in raw:
            shot["decision"] = labels(raw["decision"], "reason")
        segments.append(shot)
        ids.add(shot["id"])
        cursor = shot["timelineEndMs"]
    if cursor != duration:
        raise ValueError("镜头未覆盖完整成片")

    subtitles = [
        {**labels(cue, "text"), **interval(cue, "startMs", "endMs", duration)}
        for cue in manifest.get("subtitles", [])
    ]
    subtitles.sort(key=lambda cue: cue["startMs"])
    if any(a["endMs"] > b["startMs"] for a, b in zip(subtitles, subtitles[1:])):
        raise ValueError("字幕区间重叠")
    return {"targetDurationMs": duration, "segments": segments, "subtitles": subtitles}


def image_data(value):
    if not isinstance(value, str) or not re.fullmatch(
        r"data:image/(?:png|jpeg|webp);base64,[a-zA-Z0-9+/]+=*", value
    ):
        raise ValueError("缩略图应为内嵌的 PNG、JPEG 或 WebP")
    return value


def review_groups(groups, manifest):
    duration = manifest["targetDurationMs"]
    shots = {s["id"]: s for s in manifest["segments"]}
    result = []
    ids = set()
    for raw in groups:
        group = labels(raw, "id", "title", "prompt", "a", "b", "limit")
        group.update(interval(raw, "start", "end", duration))
        if group["id"] in ids:
            raise ValueError("审片组 ID 重复")
        ids.add(group["id"])
        if not isinstance(raw["shots"], list) or not raw["shots"]:
            raise ValueError("审片组缺少镜头")
        for key in raw["shots"]:
            shot = shots.get(key)
            if (
                not shot
                or shot["timelineStartMs"] >= group["end"]
                or shot["timelineEndMs"] <= group["start"]
            ):
                raise ValueError(f"审片组引用了区间外或不存在的镜头 {key}")
        group["shots"] = raw["shots"]
        if "thumbnail" in raw:
            group["thumbnail"] = image_data(raw["thumbnail"])
        if raw.get("reply") is not None:
            if type(raw["reply"]) is not int or not 0 <= raw["reply"] < duration:
                raise ValueError("呼应位置超出成片")
            group["reply"] = raw["reply"]
        result.append(group)
    if not result:
        raise ValueError("至少需要一个审片组")
    return result


def build(config: Path, output: Path):
    root = config.resolve().parent
    output = output.resolve()
    if output.suffix.lower() not in (".html", ".htm"):
        raise ValueError("请指定 .html 或 .htm 审片页")
    if output == config.resolve() or output == HERE / "template.html":
        raise ValueError("审片页不能覆盖配置或模板")
    project = read_json(config)

    def local(name):
        path = (root / name).resolve()
        if not path.is_file():
            raise FileNotFoundError(path)
        if path == output:
            raise ValueError("审片页不能覆盖输入文件")
        return path

    def link(name):
        relative = Path(os.path.relpath(local(name), output.parent))
        return quote(relative.as_posix())

    data = labels(project, "id", "title")
    manifest = project["manifest"]
    if isinstance(manifest, str):
        manifest = read_json(local(manifest))
    data["manifest"] = review_manifest(manifest)
    data["groups"] = review_groups(project["groups"], data["manifest"])
    data["aFile"] = link(project["aFile"])
    data["bFile"] = link(project["bFile"])
    for key in ("auditFile", "finalFile"):
        if key in project:
            data[key] = link(project[key])
    for key in ("canvas", "oldCanvas", "draft", "caseNote", "sourceLabel", "finalLabel"):
        if key in project:
            data.update(labels(project, key))
    if "poster" in project:
        data["poster"] = image_data(project["poster"])
    if "ending" in project:
        ending = project["ending"]
        start = ending["startMs"]
        if type(start) is not int or not 0 <= start < data["manifest"]["targetDurationMs"]:
            raise ValueError("片尾起点超出成片")
        data["ending"] = {
            **labels(ending, "originalNote", "revisedNote"),
            "startMs": start,
            "revised": link(ending["revised"]),
            "excerpt": link(ending["excerpt"]),
        }

    index = {}
    if "registry" in project:
        index = reference_index(read_json(local(project["registry"])))
    origins = {}
    for role in ("picture", "mix"):
        origins[role] = (
            identify(local(project[role]), index) if role in project else {"kind": "unverified"}
        )
    data["origins"] = origins
    source = origins["picture"].get("sha256")
    if source and source == origins["mix"].get("sha256"):
        data["credit"] = index[source]

    payload = json.dumps(data, ensure_ascii=False, separators=(",", ":")).replace("<", r"\u003c")
    template = (HERE / "template.html").read_text("utf8")
    script = (HERE / "review.js").read_text("utf8")
    html = template.replace("__LOGIC__", script).replace("__DATA__", payload)
    output.parent.mkdir(parents=True, exist_ok=True)
    temp = tempfile.NamedTemporaryFile(dir=output.parent, mode="w", encoding="utf8", delete=False)
    pending = Path(temp.name)
    try:
        with temp:
            temp.write(html)
        pending.replace(output)
    finally:
        pending.unlink(missing_ok=True)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description="从重剪清单与两段本地成片生成离线审片页")
    parser.add_argument("config", type=Path)
    parser.add_argument("output", type=Path)
    args = parser.parse_args()
    try:
        build(args.config, args.output)
    except (ValueError, KeyError, TypeError, AttributeError, OSError) as error:
        parser.error(str(error))
    print(args.output)
