#!/usr/bin/env python3
"""Extract plain text from a .docx (Office Open XML) file.

Usage: python3 docx_text.py <path-to-docx>
Prints extracted text (paragraphs separated by blank lines) to stdout.
Exits 1 with a message on stderr if the document cannot be read or is too short.
"""
import sys
import zipfile
from xml.etree import ElementTree as ET

W_NS = "{http://schemas.openxmlformats.org/wordprocessingml/2006/main}"


def extract(path: str) -> str:
    with zipfile.ZipFile(path) as z:
        try:
            with z.open("word/document.xml") as f:
                root = ET.parse(f).getroot()
        except KeyError:
            print("ERROR: not a valid .docx (missing word/document.xml)", file=sys.stderr)
            sys.exit(1)

    paragraphs: list[str] = []
    # Iterate every paragraph (covers body text and table cells).
    for p in root.iter(f"{W_NS}p"):
        chunks = [t.text or "" for t in p.iter(f"{W_NS}t")]
        para = "".join(chunks).strip()
        if para:
            paragraphs.append(para)
    return "\n\n".join(paragraphs)


def count_words(text: str) -> int:
    return len([w for w in text.split() if w])


if __name__ == "__main__":
    if len(sys.argv) != 2:
        print("Usage: docx_text.py <path-to-docx>", file=sys.stderr)
        sys.exit(1)
    text = extract(sys.argv[1])
    if count_words(text) < 20:
        print("ERROR: could not extract enough text from the docx (fewer than 20 words).", file=sys.stderr)
        sys.exit(1)
    sys.stdout.write(text)
