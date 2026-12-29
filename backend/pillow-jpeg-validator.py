"""Optional, local-only JPEG validator. Reads bytes from stdin, emits dimensions.
No network, no output image, no metadata extraction or original mutation.
"""
import io
import json
import sys
import warnings

try:
    from PIL import Image, ImageFile
except ImportError:
    sys.exit(3)

def structure(data):
    # Require one complete JPEG from SOI to the first actual EOI; do not accept
    # magic bytes, concatenated image payloads, bytes after EOI or truncated segments.
    if not data.startswith(b"\xff\xd8"):
        return False
    p = 2
    scan = False
    scans = 0
    while p < len(data):
        if scan:
            p = data.find(b"\xff", p)
            if p < 0:
                return False
        if data[p] != 0xff:
            return False
        p += 1
        while p < len(data) and data[p] == 0xff:
            p += 1
        if p >= len(data):
            return False
        marker = data[p]
        p += 1
        if scan and (marker == 0 or 0xd0 <= marker <= 0xd7):
            continue
        scan = False
        if marker == 0xd9:
            return scans > 0 and p == len(data)
        if marker in (0, 1, 0xd8) or 0xd0 <= marker <= 0xd7:
            return False
        if p + 2 > len(data):
            return False
        length = int.from_bytes(data[p:p + 2], "big")
        if length < 2 or p + length > len(data):
            return False
        p += length
        if marker == 0xda:
            scans += 1
            if scans > 50:
                return False
            scan = True
    return False

def main():
    max_pixels = int(sys.argv[1])
    max_dimension = int(sys.argv[2])
    data = sys.stdin.buffer.read(32 * 1024 * 1024 + 1)
    if len(data) > 32 * 1024 * 1024 or not structure(data):
        return 2
    Image.MAX_IMAGE_PIXELS = max_pixels
    ImageFile.LOAD_TRUNCATED_IMAGES = False
    try:
        with warnings.catch_warnings():
            warnings.simplefilter("error", Image.DecompressionBombWarning)
            with Image.open(io.BytesIO(data), formats=["JPEG"]) as im:
                w, h = im.size
                if im.format != "JPEG" or not (1 <= w <= max_dimension and 1 <= h <= max_dimension and w * h <= max_pixels):
                    return 2
                im.verify()
            # verify alone doesn't decode JPEG pixels; load every pixel on a fresh decoder.
            with Image.open(io.BytesIO(data), formats=["JPEG"]) as im:
                if not (im.size == (w, h) and im.format == "JPEG"):
                    return 2
                im.load()
        print(json.dumps({"width": w, "height": h}))
        return 0
    except Exception:
        # Never surface potentially private embedded metadata or parser output.
        return 2

if __name__ == "__main__":
    sys.exit(main())
