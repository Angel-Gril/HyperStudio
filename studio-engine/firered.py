"""Run the pinned OpenStoryline split_shots helpers on the job's local MP4."""

import json
import shutil
import sys
from pathlib import Path

from open_storyline.nodes.core_nodes.split_shots import (
    convert_scenes_to_split_points_seconds,
    detect_scenes_with_transnetv2_without_proxy,
    enforce_shot_duration_constraints_on_split_points_seconds,
    load_transnetv2_model_cached,
)


def main():
    weights, duration_arg = sys.argv[1:]
    duration = int(duration_arg)
    model = load_transnetv2_model_cached(weights, device="cpu")
    scenes = detect_scenes_with_transnetv2_without_proxy(
        model, Path("input.mp4"), shutil.which("ffmpeg")
    )
    if not scenes:
        raise ValueError("No frames read")
    cuts = enforce_shot_duration_constraints_on_split_points_seconds(
        convert_scenes_to_split_points_seconds(scenes),
        total_duration_milliseconds=duration,
        min_shot_duration_milliseconds=500,
        max_shot_duration_milliseconds=None,
    )
    print(json.dumps([0, *(round(t * 1000) for t in cuts), duration]))


if __name__ == "__main__":
    main()
