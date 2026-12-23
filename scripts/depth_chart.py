"""Draws docs/depth_cost.png: the GPU time of a frame against the depth of the view.

Reads the CSV written by `npm run gpu:bench -- --csv …` (or by the /?bench page).
Transparent background, legible on GitHub's light and dark themes.

    uv run python scripts/depth_chart.py validation/results/apple_m5_pro_bench.csv \\
        --label "Apple M5 Pro"
"""

from __future__ import annotations

import argparse
import csv
from pathlib import Path

import matplotlib

matplotlib.use("Agg")
import matplotlib.pyplot as plt

from benchmark import INK, LINE_COLOURS

THIS, PREVIOUS = LINE_COLOURS["webgpu"], LINE_COLOURS["webgl2"]
SCENES = [("spiral", "around a fixed point", "-", "o"), ("typical", "typical boundary point", "--", "s")]


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("csv", type=Path)
    parser.add_argument("--label", required=True, help="GPU name for the title")
    parser.add_argument("--out", type=Path, default=Path("docs/depth_cost.png"))
    args = parser.parse_args()

    lines = [line for line in args.csv.read_text().splitlines() if not line.startswith("#")]
    rows = list(csv.DictReader(lines))

    style = {f"{part}.color": INK for part in ("text", "xtick", "ytick")}
    style |= {"axes.labelcolor": INK, "axes.edgecolor": INK, "font.size": 10}
    with plt.rc_context(style):
        fig, ax = plt.subplots(figsize=(8, 4.2), dpi=300)
        fig.patch.set_alpha(0)
        ax.patch.set_alpha(0)
        for column, colour, engine in [
            ("baselineGpuMs", PREVIOUS, "Version 1"),
            ("gpuMs", THIS, "Version 2"),
        ]:
            for scene, label, dash, marker in SCENES:
                points = [
                    (int(r["depth"]), float(r[column])) for r in rows if r["scene"] == scene and r[column]
                ]
                ax.plot(
                    *zip(*points, strict=True),
                    color=colour, linestyle=dash, marker=marker, markersize=5, linewidth=2,
                    label=f"{engine}, {label}",
                )  # fmt: skip
        ax.text(24, 10.5, "version 1 stops at 1e-20")
        ax.text(24, 1.7, "version 2: the same cost at 1e-1 and at 1e-1000")
        ax.set_xscale("log")
        ax.set_yscale("log")
        ax.set_ylim(0.3, 40)
        depths = [1, 3, 10, 30, 100, 300, 1000]
        ax.set_xticks(depths, [f"1e-{d}" for d in depths])
        ax.set_yticks([0.5, 1, 2, 5, 10, 20], ["0.5", "1", "2", "5", "10", "20"])
        ax.minorticks_off()
        ax.set_xlabel("height of the view, deeper zoom →")
        ax.set_ylabel("GPU time per frame (ms, log)")
        ax.set_title(f"What depth costs, {args.label}, 1920×1080")
        ax.grid(color=INK, alpha=0.25, linewidth=0.8)
        ax.set_axisbelow(True)
        for side in ("top", "right"):
            ax.spines[side].set_visible(False)
        ax.legend(loc="upper right", fontsize=8.5, frameon=False)
        fig.tight_layout()
        fig.savefig(args.out, transparent=True)
    print(f"-> {args.out}")


if __name__ == "__main__":
    main()
