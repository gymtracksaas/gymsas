"""Inspect embedded HTML-report ZIPs in memory; never extract or print contents."""
import base64
import io
import json
import re
import sys
import zipfile
from pathlib import Path

limit = 64 * 1024 * 1024
path = Path(sys.argv[1])
if path.stat().st_size > limit:
    raise SystemExit("HTML report too large for bounded privacy inspection")
secrets = json.load(sys.stdin)
html = path.read_text(encoding="utf-8")
archives = re.findall(r"data:application/zip;base64,([A-Za-z0-9+/=]+)", html)
if not archives:
    raise SystemExit("Expected embedded report archive unavailable; privacy unverified")
pattern = re.compile(r"eyJ[A-Za-z0-9_-]{12,}\.[A-Za-z0-9_-]{12,}\.[A-Za-z0-9_-]{12,}|sb_secret_[A-Za-z0-9_-]+")
checked = 0
for encoded in archives:
    with zipfile.ZipFile(io.BytesIO(base64.b64decode(encoded, validate=True))) as archive:
        entries = archive.infolist()
        if len(entries) > 10000 or sum(item.file_size for item in entries) > limit:
            raise SystemExit("Embedded report archive exceeds privacy inspection bound")
        for item in entries:
            if item.is_dir():
                continue
            text = archive.read(item).decode("utf-8", errors="replace")
            if any(value in text or json.dumps(value, ensure_ascii=False)[1:-1] in text for value in secrets) or pattern.search(text):
                raise SystemExit("Possible credential or fixture PII in embedded report; publication blocked")
            checked += 1
print(f"Embedded HTML privacy check passed for {checked} entries")
