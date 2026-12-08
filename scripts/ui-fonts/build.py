"""Builds the small UI font subsets in src/app/ui-fonts/ and their @font-face rules (ui-fonts.css).

Why: Fontsource and lxgw-wenkai-webfont slice the CJK fonts by unicode-range into ~100 files of
hundreds of glyphs each. A page with a few hundred Chinese characters touches a dozen or more
slices, so the Chinese landing page downloaded ~2 MB of fonts for ~300 characters. These subsets
hold exactly the characters the interface itself renders, in three tiers, each with a unicode-range,
so a browser fetches a tier only when the page uses one of its characters:

  tier 0  the few non-Latin characters English pages show (the 中 on the language switch,
          — … in handwriting, symbols drawn by CSS content such as ◆ ←), so English readers fetch
          no CJK file larger than a few KB
  tier 1  what a first-time Chinese reader sees (scripts/ui-fonts/first-visit-chars.txt)
  tier 2  every other Chinese character in the interface copy

Anything else (a reader's own dream text) still falls back to the original slices.

Run after changing interface copy:
  python3 -m venv /tmp/fontenv && /tmp/fontenv/bin/pip install fonttools brotli
  curl -L -o /tmp/NotoSerifSC.ttf "https://github.com/google/fonts/raw/2e61f4355afd22b801791b0df176065082423b87/ofl/notoserifsc/NotoSerifSC%5Bwght%5D.ttf"
  /tmp/fontenv/bin/python scripts/ui-fonts/build.py /tmp/NotoSerifSC.ttf
(node scripts/ui-fonts/collect-first-visit-chars.mjs refreshes tier 1 from the live site first.)

Sources match what the site already ships, so glyphs look the same as the slices they replace:
Noto Serif SC 2.003 variable (the build Fontsource uses) and LXGW WenKai 1.250, rebuilt from the
package's own slices.
"""
import glob, io, os, re, sys, tempfile
from fontTools import subset
from fontTools.merge import Merger
from fontTools.ttLib import TTFont

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", ".."))
OUT = os.path.join(ROOT, "src", "app", "ui-fonts")
NOTO_SC = sys.argv[1] if len(sys.argv) > 1 else sys.exit("usage: build.py /path/to/NotoSerifSC[wght].ttf")

CJK = re.compile(r"[　-〿㐀-䶿一-鿿＀-￯⺀-⿟㄀-ㄯ]")
# server-only prompt text, never rendered
SKIP = ("/api/", "dreamEmotionCalibration.ts", "imagePrompt.ts", "notebookSound.ts")  # notebookSound: a regex range, not copy
NOTO_SC_VERSION = "Version 2.003"  # must match the Fontsource slices it sits in front of
LXGW_VERSION = "Version 1.250"
EN_CJK = {"中"}  # LangToggle on English pages
# The server renders English first; a saved Chinese choice switches lang before first paint, so for a
# moment English copy is laid out in the Chinese serif stack and its ’ — … pull in a 78 KB slice.
EN_SERIF_PUNCT = set("’‘“”—–…·→")  # → also closes Chinese action links (nb-act-quiet)
EN_HAND_PUNCT = set("“”—–…·→")  # in LXGW handwriting on English pages
# Written dates ("十二月七日 周一", "六点四十二分") change daily, so a scrape only ever sees today's.
DATE_CHARS = set("〇零一二三四五六七八九十月日周年点分半")


def ui_chars():
    chars = set()
    for f in glob.glob(os.path.join(ROOT, "src", "**", "*.ts*"), recursive=True):
        if any(s in f for s in SKIP):
            continue
        text = open(f, encoding="utf8").read()
        text = re.sub(r"/\*.*?\*/", "", text, flags=re.S)
        text = re.sub(r"(?m)^\s*//.*$", "", text)
        chars |= set(CJK.findall(text))
    return chars


def first_visit_chars():
    path = os.path.join(os.path.dirname(__file__), "first-visit-chars.txt")
    return set(open(path, encoding="utf8").read().strip()) | DATE_CHARS


def css_content_chars():
    """Symbols drawn by CSS content (pseudo-elements); tiny, so they ride in tier 0 (English pages use them too)."""
    chars = set()
    for f in glob.glob(os.path.join(ROOT, "src", "**", "*.css"), recursive=True):
        if f.endswith("ui-fonts.css"):
            continue
        for value in re.findall(r"""content:\s*(?:"([^"]*)"|'([^']*)')""", open(f, encoding="utf8").read()):
            value = "".join(value)
            value = re.sub(r"\\([0-9a-fA-F]{1,6})\s?", lambda m: chr(int(m.group(1), 16)), value)
            chars |= {c for c in value if ord(c) > 0x2000}
    return chars


def options(layout=True):
    o = subset.Options()
    o.layout_features = ["*"] if layout else []
    o.name_IDs = ["*"]
    o.notdef_outline = True
    o.hinting = False
    o.desubroutinize = True
    return o


def ranges(cps):
    out, start, prev = [], None, None
    for c in sorted(cps):
        if start is None:
            start = prev = c
        elif c == prev + 1:
            prev = c
        else:
            out.append((start, prev))
            start = prev = c
    if start is not None:
        out.append((start, prev))
    return ", ".join(f"U+{a:X}" if a == b else f"U+{a:X}-{b:X}" for a, b in out)


def subset_font(src, cps, dest, layout=True):
    font = TTFont(src)
    s = subset.Subsetter(options(layout))
    s.populate(unicodes=sorted(cps))
    s.subset(font)
    font.flavor = "woff2"
    font.save(dest)
    return set(TTFont(dest).getBestCmap()) & set(cps)


def lxgw_subset(cps, dest):
    """LXGW ships only as slices; cut each slice down to the wanted characters and merge them."""
    parts = []
    for p in sorted(glob.glob(os.path.join(ROOT, "node_modules/lxgw-wenkai-webfont/files/lxgwwenkai-regular-subset-*.woff2"))):
        font = TTFont(p)
        have = set(cps) & set(font.getBestCmap())
        if not have:
            continue
        s = subset.Subsetter(options(layout=False))  # Merger can't reconcile OpenType layout; CJK doesn't need it
        s.populate(unicodes=sorted(have))
        s.subset(font)
        font.flavor = None
        buf = io.BytesIO()
        font.save(buf)
        buf.seek(0)
        parts.append(TTFont(buf))
    if not parts:
        return set()
    with tempfile.TemporaryDirectory() as work:  # Merger wants file paths
        tmp = []
        for i, part in enumerate(parts):
            path = os.path.join(work, f"lxgw-part-{i}.ttf")
            part.save(path)
            tmp.append(path)
        merged = Merger().merge(tmp)
    merged.flavor = "woff2"
    merged.save(dest)
    return set(TTFont(dest).getBestCmap()) & set(cps)


def face(family, file, weight, cps, fmt="woff2"):
    return (
        "@font-face {\n"
        f'  font-family: "{family}";\n'
        "  font-style: normal;\n"
        "  font-display: swap;\n"
        f"  font-weight: {weight};\n"
        f'  src: url("./ui-fonts/{file}") format("{fmt}");\n'
        f"  unicode-range: {ranges(cps)};\n"
        "}\n"
    )


def check_version(path, expected):
    version = TTFont(path)["name"].getDebugName(5) or ""
    if not version.startswith(expected):
        sys.exit(f"{path}: {version!r}, expected {expected}; the subsets must match the slices they front")


def main():
    check_version(NOTO_SC, NOTO_SC_VERSION)
    check_version(sorted(glob.glob(os.path.join(ROOT, "node_modules/lxgw-wenkai-webfont/files/lxgwwenkai-regular-subset-*.woff2")))[0], LXGW_VERSION)
    os.makedirs(OUT, exist_ok=True)
    for old in glob.glob(os.path.join(OUT, "*.woff2")):
        os.remove(old)

    ui = {ord(c) for c in ui_chars()}
    tier0 = {ord(c) for c in EN_CJK}
    symbols = {ord(c) for c in css_content_chars()}
    tier0 = tier0 | symbols
    tier1 = {ord(c) for c in first_visit_chars()} - tier0
    tier2 = ui - tier0 - tier1
    punct = {ord(c) for c in EN_HAND_PUNCT}

    css = ["/* Generated by scripts/ui-fonts/build.py; do not edit. See that file for why. */\n"]
    sizes = []

    # Noto Serif SC: one variable source, three tiers
    serif_punct = {ord(c) for c in EN_SERIF_PUNCT}
    for name, cps in (("0", tier0 | serif_punct), ("1", tier1 - serif_punct), ("2", tier2 - serif_punct)):
        file = f"noto-serif-sc-ui-{name}.woff2"
        got = subset_font(NOTO_SC, cps, os.path.join(OUT, file))
        css.append(face("Noto Serif SC UI", file, "200 900", got, "woff2-variations"))
        sizes.append((file, len(got)))

    # LXGW WenKai: tier 0 is English handwriting punctuation, then the same CJK tiers
    # a code point may live in one tier only: overlapping faces resolve to the later (bigger) file
    for name, cps in (("0", punct | tier0), ("1", tier1 - punct), ("2", tier2 - punct)):
        file = f"lxgwwenkai-ui-{name}.woff2"
        got = lxgw_subset(cps, os.path.join(OUT, file))
        css.append(face("LXGW WenKai UI", file, "400", got))
        sizes.append((file, len(got)))

    # Not handled: English pages still fetch Noto Serif's 64 KB math slice for →. That slice has no →
    # glyph; → ends up in "Noto Serif Fallback" (local Times, synthetic bold in links). Any override
    # either changes how the arrow looks or (an empty face) makes the browser try the math slice anyway.

    open(os.path.join(ROOT, "src", "app", "ui-fonts.css"), "w", encoding="utf8").write("\n".join(css))
    for file, n in sizes:
        print(f"{file:32} {n:5} chars {os.path.getsize(os.path.join(OUT, file)) / 1024:7.1f} KB")


main()
