"""Prepare just the FireRed detector at image build time, with pinned sources."""

import hashlib
import sys
import urllib.request
from pathlib import Path

COMMIT = "c9e945215586f45c12a61c1951ee9a8e9c43a027"
ORIGIN = f"https://raw.githubusercontent.com/FireRedTeam/FireRed-OpenStoryline/{COMMIT}/"
ROOT = Path(sys.argv[1])
LOCAL = Path(sys.argv[2]) if len(sys.argv) > 2 else None


def source(path, expected):
    if LOCAL:
        data = (LOCAL / Path(path).name).read_bytes()
    else:
        with urllib.request.urlopen(ORIGIN + path, timeout=60) as response:
            data = response.read()
    if hashlib.sha256(data).hexdigest() != expected:
        raise ValueError(f"Checksum mismatch: {path}")
    return data.decode("utf-8")


def write(path, text):
    dest = ROOT / path
    dest.parent.mkdir(parents=True, exist_ok=True)
    dest.write_text(text, encoding="utf-8")


write("LICENSE", source("LICENSE", "25d0c3c01beb2aa534ce986c0ac86e91f8a34864baf497f84d025074e74b8247"))
write(
    "open_storyline/utils/ffmpeg_utils.py",
    source(
        "src/open_storyline/utils/ffmpeg_utils.py",
        "f5e427e9cd42a1e5a2609fa1f9396c0e3306965abfc44a76bcde214408b8ebaf",
    ),
)

# FireRed 把独立检测函数和 MCP 节点放在同一文件。保留检测代码与常量，
# 去掉节点注册和其依赖，镜像不用安装无关的对话、语音、向量检索等服务。
detector = source(
    "src/open_storyline/nodes/core_nodes/split_shots.py",
    "a50a9f911ba7e0281030b353d9e56050247f46dd34d0deb883a8c0bc03b6688b",
)
header, _, rest = detector.partition("from open_storyline.nodes.core_nodes.base_node")
helpers = rest[rest.index("MODEL_CACHE_MAXSIZE =") : rest.index("# Node implementation")]
write(
    "open_storyline/nodes/core_nodes/split_shots.py",
    f"# FireRed-OpenStoryline {COMMIT}, Apache-2.0. Modified to omit MCP node registration and imports.\n"
    + header
    + "from open_storyline.utils.ffmpeg_utils import read_video_frames_as_rgb24\n\n"
    + helpers,
)
