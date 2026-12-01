#!/usr/bin/env python3
"""Extract the three project reference PDFs into page-numbered Markdown."""

from __future__ import annotations

import argparse
import re
import sys
from pathlib import Path

try:
    from pypdf import PdfReader
except ImportError as exc:  # Give a direct action when the required library is absent.
    raise SystemExit(
        "pypdf is required. Install it with: python -m pip install pypdf"
    ) from exc


REFERENCE_DIR = Path(__file__).resolve().parent / "docs" / "reference"
DOCUMENTS = {
    "SDD": {
        "title": "Software Design Document (SDD)",
        "matches": ("sdd", "softwaredesign"),
    },
    "Database-Design": {
        "title": "Database Design Document",
        "matches": ("database", "dbdesign"),
    },
    "API-Design": {
        "title": "API Design Document",
        "matches": ("api",),
    },
}


def normalized_name(path: Path) -> str:
    return re.sub(r"[^a-z0-9]", "", path.stem.lower())


def find_pdf(key: str, markers: tuple[str, ...]) -> Path:
    candidates = sorted(REFERENCE_DIR.glob("*.pdf"))
    matches = [
        path
        for path in candidates
        if any(marker in normalized_name(path) for marker in markers)
    ]
    if not matches:
        raise FileNotFoundError(f"No PDF found for {key} in {REFERENCE_DIR}")
    if len(matches) > 1:
        names = ", ".join(path.name for path in matches)
        raise RuntimeError(f"Ambiguous PDFs for {key}: {names}")
    return matches[0]


def convert(pdf_path: Path, title: str, overwrite: bool) -> tuple[int, list[int], int]:
    markdown_path = pdf_path.with_suffix(".md")
    if markdown_path.exists() and not overwrite:
        raise FileExistsError(
            f"Refusing to overwrite existing file: {markdown_path}. "
            "Use --overwrite to replace it."
        )

    reader = PdfReader(str(pdf_path))
    sections: list[str] = [f"# {title}\n", f"Source PDF: `{pdf_path.name}`\n"]
    empty_pages: list[int] = []
    extracted_chars = 0

    for page_number, page in enumerate(reader.pages, start=1):
        text = (page.extract_text() or "").strip()
        if not text:
            empty_pages.append(page_number)
        else:
            extracted_chars += len(text)
        sections.extend((f"## Page {page_number}\n", text or "[No extractable text on this page.]", "\n"))

    if extracted_chars == 0:
        print(
            f"FAILED: {pdf_path.name}: no extractable text across "
            f"{len(reader.pages)} pages; no Markdown file written (OCR may be required).",
            file=sys.stderr,
        )
        return len(reader.pages), empty_pages, 0

    markdown_path.write_text("\n".join(sections).rstrip() + "\n", encoding="utf-8")
    return len(reader.pages), empty_pages, extracted_chars


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "--overwrite",
        action="store_true",
        help="replace an existing Markdown output with the same filename",
    )
    args = parser.parse_args()

    results: list[tuple[str, Path | None, int, list[int], int]] = []
    for key, document in DOCUMENTS.items():
        try:
            pdf_path = find_pdf(key, document["matches"])
            pages, empty_pages, chars = convert(
                pdf_path, document["title"], args.overwrite
            )
            output = pdf_path.with_suffix(".md") if chars else None
            results.append((key, output, pages, empty_pages, chars))
        except (FileNotFoundError, FileExistsError, RuntimeError) as exc:
            print(f"FAILED: {exc}", file=sys.stderr)
            return 1

    print("Conversion report:")
    failed = False
    for key, output, pages, empty_pages, chars in results:
        if output is None:
            failed = True
            print(f"- {key}: {pages} pages; 0 extracted characters; FAILED")
            continue
        status = "SUCCESS" if not empty_pages else "PARTIAL: inspect empty pages"
        print(
            f"- {key}: {pages} pages processed; {chars} extracted characters; "
            f"{output.name}; {status}"
        )
        if empty_pages:
            print(f"  Pages with no extracted text: {', '.join(map(str, empty_pages))}")

    return 1 if failed else 0


if __name__ == "__main__":
    raise SystemExit(main())
