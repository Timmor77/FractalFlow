"""Fixed-size magnification readout, typeset at high resolution."""

import os
from functools import lru_cache

from PIL import Image, ImageDraw, ImageFont


@lru_cache(maxsize=12)
def font(size: int):
    for path in [
        "/System/Library/Fonts/SFNS.ttf",
        "C:/Windows/Fonts/segoeui.ttf",
        "/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf",
    ]:
        if os.path.exists(path):
            face = ImageFont.truetype(path, size)
            if path.endswith("SFNS.ttf"):
                face.set_variation_by_axes([100, 19, 400, 535])
            return face
    return ImageFont.load_default(size=size)


def stamp(image: Image.Image, scale: float):
    zoom = 3 / scale
    if zoom < 999.5:
        mantissa = str(round(zoom)) if zoom >= 9.95 else f"{zoom:.1f}"
        exponent = 0
    else:
        # Round before splitting to carry 9.99 into the next decade.
        mantissa, power = f"{zoom:.1e}".split("e")
        exponent = int(power)
    label = plate(image.width, mantissa, exponent)
    margin = round(image.width * 0.021)
    image.alpha_composite(label, (margin, image.height - margin - label.height))


@lru_cache(maxsize=160)
def plate(width: int, mantissa: str, exponent: int):
    k = max(3, round(2 * width / 800))
    badge = Image.new("RGBA", (112 * k, 34 * k))
    draw = ImageDraw.Draw(badge)
    draw.rounded_rectangle(
        (0, 0, badge.width - 1, badge.height - 1),
        radius=9 * k,
        fill=(4, 13, 35, 206),
        outline=(222, 234, 255, 90),
        width=max(1, k // 2),
    )

    def glyph(x, y, char, size=17.5, color=(249, 251, 255)):
        face = font(round(size * k))
        left, top, right, bottom = draw.textbbox((0, 0), char, font=face)
        draw.text((x * k - (left + right) / 2, y * k - (bottom + top) / 2), char, font=face, fill=color)

    # Fixed advances keep all the decimal points and the exponent stationary.
    if exponent:
        glyph(15, 17.5, "×", 20, (255, 195, 82))
        for x, ch in zip([31, 39, 47, 59, 68, 79], mantissa + "·10", strict=True):
            glyph(x, 23 if ch == "." else 17.5, ch)
        for i, ch in enumerate(str(exponent)):
            glyph(90 + 8 * i, 12, ch, 12)
    else:
        glyph(38, 17.5, "×", 20, (255, 195, 82))
        for i, ch in enumerate(mantissa):
            glyph(63 + (i - (len(mantissa) - 1) / 2) * 10, 23 if ch == "." else 17.5, ch)
    return badge.resize((round(112 * width / 800), round(34 * width / 800)), Image.Resampling.LANCZOS)
