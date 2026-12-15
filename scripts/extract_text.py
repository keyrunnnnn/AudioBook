#!/usr/bin/env python3
"""Extract book text (EPUB or PDF) into chapter JSON for the sync pipeline.

The actual book file for this project is an EPUB (not PDF), so EPUB is the
primary path; PDF is supported too because the original spec asked for it.

Usage:
    python3 scripts/extract_text.py "Belonging - Sonia Gandhi.epub" --out data/book.json
    python3 scripts/extract_text.py book.pdf --out data/book.json   # needs: pip install pypdf

Output JSON:
    {
      "source": "...", "format": "epub"|"pdf",
      "chapters": [{"title": "...", "paragraphs": ["...", ...]}, ...]
    }

EPUB path uses only the Python standard library (zipfile + XML + html.parser).
This script has been syntax-checked but NOT run against the real book file
(it lives in Drive and was intentionally not downloaded during the build).
"""
import argparse
import json
import re
import sys
import zipfile
from html.parser import HTMLParser
from pathlib import Path
from xml.etree import ElementTree as ET

NS = {
    "container": "urn:oasis:names:tc:opendocument:xmlns:container",
    "opf": "http://www.idpf.org/2007/opf",
    "dc": "http://purl.org/dc/elements/1.1/",
}


class TextExtractor(HTMLParser):
    """Collect paragraph-ish text blocks from XHTML, skipping scripts/styles."""

    BLOCK_TAGS = {"p", "h1", "h2", "h3", "h4", "li", "blockquote", "div"}

    def __init__(self) -> None:
        super().__init__(convert_charrefs=True)
        self.blocks: list[str] = []
        self._current: list[str] = []
        self._skip_depth = 0

    def handle_starttag(self, tag, attrs):
        if tag in ("script", "style"):
            self._skip_depth += 1
        if tag in self.BLOCK_TAGS:
            self._flush()

    def handle_endtag(self, tag):
        if tag in ("script", "style") and self._skip_depth:
            self._skip_depth -= 1
        if tag in self.BLOCK_TAGS:
            self._flush()

    def handle_data(self, data):
        if not self._skip_depth:
            self._current.append(data)

    def _flush(self):
        text = re.sub(r"\s+", " ", " ".join(self._current)).strip()
        self._current = []
        if len(text) > 1:
            self.blocks.append(text)

    def close(self):
        super().close()
        self._flush()


def extract_epub(path: Path) -> list[dict]:
    with zipfile.ZipFile(path) as zf:
        container = ET.fromstring(zf.read("META-INF/container.xml"))
        rootfile = container.find(".//container:rootfile", NS).get("full-path")
        opf_dir = str(Path(rootfile).parent)
        opf = ET.fromstring(zf.read(rootfile))

        manifest = {}
        for item in opf.findall(".//opf:manifest/opf:item", NS):
            manifest[item.get("id")] = item.get("href")

        chapters = []
        for itemref in opf.findall(".//opf:spine/opf:itemref", NS):
            href = manifest.get(itemref.get("idref"))
            if not href:
                continue
            full = f"{opf_dir}/{href}" if opf_dir not in (".", "") else href
            # Normalize ../ etc. inside the zip
            full = str(Path(full)).replace("\\", "/")
            try:
                raw = zf.read(full)
            except KeyError:
                # Some EPUBs URL-encode hrefs
                from urllib.parse import unquote

                raw = zf.read(unquote(full))
            parser = TextExtractor()
            parser.feed(raw.decode("utf-8", errors="replace"))
            parser.close()
            if not parser.blocks:
                continue
            title = parser.blocks[0][:120]
            chapters.append({"title": title, "paragraphs": parser.blocks})
        return chapters


def extract_pdf(path: Path) -> list[dict]:
    try:
        from pypdf import PdfReader
    except ImportError:
        sys.exit("PDF support needs pypdf:  pip install pypdf")
    reader = PdfReader(str(path))
    chapters = []
    # One "chapter" per PDF outline entry if present, else whole book as one.
    try:
        outline = reader.outline
    except Exception:
        outline = []
    if outline:
        # Flatten top-level outline entries with page numbers
        entries = []

        def walk(items):
            for item in items:
                if isinstance(item, list):
                    walk(item)
                else:
                    try:
                        entries.append((item.title, reader.get_destination_page_number(item)))
                    except Exception:
                        pass

        walk(outline)
        entries.sort(key=lambda e: e[1])
        for i, (title, start_page) in enumerate(entries):
            end_page = entries[i + 1][1] if i + 1 < len(entries) else len(reader.pages)
            paragraphs = []
            for page in reader.pages[start_page:end_page]:
                text = page.extract_text() or ""
                paragraphs += [p.strip() for p in text.split("\n\n") if p.strip()]
            chapters.append({"title": str(title), "paragraphs": paragraphs})
    else:
        paragraphs = []
        for page in reader.pages:
            text = page.extract_text() or ""
            paragraphs += [p.strip() for p in text.split("\n\n") if p.strip()]
        chapters.append({"title": path.stem, "paragraphs": paragraphs})
    return chapters


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("input", help="EPUB or PDF file")
    ap.add_argument("--out", default="data/book.json")
    args = ap.parse_args()

    path = Path(args.input)
    if not path.exists():
        sys.exit(f"Input not found: {path}")
    suffix = path.suffix.lower()
    if suffix == ".epub":
        chapters, fmt = extract_epub(path), "epub"
    elif suffix == ".pdf":
        chapters, fmt = extract_pdf(path), "pdf"
    else:
        sys.exit(f"Unsupported format: {suffix} (expected .epub or .pdf)")

    out = Path(args.out)
    out.parent.mkdir(parents=True, exist_ok=True)
    out.write_text(
        json.dumps(
            {"source": path.name, "format": fmt, "chapters": chapters},
            ensure_ascii=False,
            indent=2,
        ),
        encoding="utf-8",
    )
    total_paras = sum(len(c["paragraphs"]) for c in chapters)
    print(f"Wrote {out}: {len(chapters)} chapters/sections, {total_paras} paragraphs ({fmt})")


if __name__ == "__main__":
    main()
