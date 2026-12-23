"""Build the app icon from the frontend logo (W:/ZoneTrading/public/branding).

The source ``zonet-logo.png`` is a black logo on a transparent background, so on
a dark taskbar it would vanish. The icon draws the logo in white on a dark
rounded square, which reads on light and dark taskbars alike.

Outputs: ``assets/zonetrading.ico`` (16-256 px), ``assets/zonetrading.png``
(256 px, Tk/tray) and ``linux/zonetrading.png`` (256 px, .desktop entry).

Usage: ``python tools/make_icon.py [path/to/zonet-logo.png]``
"""

from __future__ import annotations

import sys
from pathlib import Path

from PIL import Image, ImageChops, ImageDraw

DESKTOP = Path(__file__).resolve().parents[1]
DEFAULT_SOURCE = DESKTOP.parents[1] / "ZoneTrading" / "public" / "branding"
SIZES = (16, 24, 32, 48, 64, 128, 256)
BACKDROP = (13, 17, 23, 255)  # near-black, like the app's dark theme
BORDER = (58, 66, 78, 255)


def white_logo(source: Path) -> Image.Image:
    """The logo's alpha as a white glyph, cropped to its content."""

    logo = Image.open(source).convert("RGBA")
    alpha = logo.getchannel("A")
    bbox = alpha.getbbox()
    if bbox is None:
        raise SystemExit(f"{source} is empty")
    glyph = Image.new("RGBA", logo.size, (255, 255, 255, 0))
    glyph.putalpha(alpha)
    return glyph.crop(bbox)


def render(glyph: Image.Image, size: int) -> Image.Image:
    scale = 4  # draw large, downsample once for smooth edges
    canvas = size * scale
    image = Image.new("RGBA", (canvas, canvas), (0, 0, 0, 0))
    draw = ImageDraw.Draw(image)
    radius = int(canvas * 0.22)
    draw.rounded_rectangle(
        (0, 0, canvas - 1, canvas - 1),
        radius=radius,
        fill=BACKDROP,
        outline=BORDER if size >= 32 else None,
        width=max(1, canvas // 64),
    )
    # Small icons need the logo larger to stay legible.
    padding = 0.08 if size <= 24 else 0.12
    box = int(canvas * (1 - 2 * padding))
    ratio = min(box / glyph.width, box / glyph.height)
    fitted = glyph.resize(
        (max(1, int(glyph.width * ratio)), max(1, int(glyph.height * ratio))),
        Image.LANCZOS,
    )
    offset = ((canvas - fitted.width) // 2, (canvas - fitted.height) // 2)
    layer = Image.new("RGBA", image.size, (0, 0, 0, 0))
    layer.paste(fitted, offset)
    # Keep the glyph inside the rounded square.
    mask = ImageChops.multiply(layer.getchannel("A"), image.getchannel("A"))
    layer.putalpha(mask)
    image.alpha_composite(layer)
    return image.resize((size, size), Image.LANCZOS)


def main(argv: list[str]) -> int:
    source = Path(argv[1]) if len(argv) > 1 else DEFAULT_SOURCE / "zonet-logo.png"
    glyph = white_logo(source)
    images = {size: render(glyph, size) for size in SIZES}
    assets = DESKTOP / "assets"
    assets.mkdir(exist_ok=True)
    largest = images[256]
    largest.save(
        assets / "zonetrading.ico",
        format="ICO",
        sizes=[(size, size) for size in SIZES],
        append_images=[images[size] for size in SIZES if size != 256],
    )
    largest.save(assets / "zonetrading.png")
    images[32].save(assets / "zonetrading-32.png")
    (DESKTOP / "linux").mkdir(exist_ok=True)
    largest.save(DESKTOP / "linux" / "zonetrading.png")
    print(f"Icon written from {source}")
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv))
