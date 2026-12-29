"""Isolated single-image conversion. No file arguments or metadata passthrough."""
import io
import sys
import warnings

try:
    import resource
    resource.setrlimit(resource.RLIMIT_AS, (384 << 20, 384 << 20))
    resource.setrlimit(resource.RLIMIT_CPU, (3, 3))
    resource.setrlimit(resource.RLIMIT_CORE, (0, 0))
    from PIL import Image, ImageOps
except Exception:
    sys.exit(3)

def render():
    warnings.simplefilter("error")
    Image.MAX_IMAGE_PIXELS = 12_000_000
    data = sys.stdin.buffer.read((8 << 20) + 1)
    fmt = sys.argv[1]
    if fmt not in ("PNG", "JPEG") or not 0 < len(data) <= 8 << 20:
        raise ValueError()
    with Image.open(io.BytesIO(data), formats=[fmt]) as src:
        if max(src.size) > 8192 or src.width * src.height > 12_000_000 or src.format != fmt or getattr(src, "n_frames", 1) != 1:
            raise ValueError()
        src.load()
        src.thumbnail((480, 480), Image.Resampling.LANCZOS)
        pixels = ImageOps.exif_transpose(src).convert("RGBA")
        clean = Image.new("RGB", pixels.size, "white")
        clean.paste(pixels, mask=pixels.getchannel("A"))
        out = io.BytesIO()
        clean.save(out, "JPEG", quality=76, subsampling=2)
        if out.getvalue() == data:
            out = io.BytesIO()
            clean.save(out, "JPEG", quality=67, subsampling=0)
        if out.tell() > 192 * 1024 or out.getvalue() == data:
            raise ValueError()
        sys.stdout.buffer.write(out.getvalue())

try:
    render()
except Exception:
    sys.exit(2)
