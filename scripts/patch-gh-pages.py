import hashlib
import os
import re
import sys
import json
import glob

dist_dir = "dist"
PLACEHOLDER = 'const BUILD_ASSETS = []; const BUILD_ID = "dev"; const ENTRY = "";'

# 1. Rewrite HTML files
for hfile in ["index.html", "404.html"]:
    p = os.path.join(dist_dir, hfile)
    if not os.path.exists(p):
        continue
    with open(p, "r", encoding="utf-8") as f:
        html = f.read()

    # Ensure <base href="/Aeres/"> is in head
    if "<base href=" not in html:
        html = html.replace("<head>", '<head><base href="/Aeres/">')

    # Rewrite absolute paths to /Aeres/ prefix
    html = re.sub(
        r'''(href|src)=["']/(assets/|manifest\.webmanifest|favicon\.svg|icons/|fonts/|pass1/|__grok/)''',
        r'\1="/Aeres/\2',
        html
    )

    with open(p, "w", encoding="utf-8") as f:
        f.write(html)

# Root-absolute paths in inline scripts (the TanStack router manifest
# preloads "/assets/…", which ignores <base> and 404s on Pages).
# Quoted "/assets|fonts|icons|__grok/…" only. Already-prefixed and
# external URLs are left alone, so a second run cannot emit /Aeres/Aeres/.
for dirpath, _dirnames, filenames in os.walk(dist_dir):
    for filename in filenames:
        if not filename.endswith(".html"):
            continue
        p = os.path.join(dirpath, filename)
        with open(p, "r", encoding="utf-8") as f:
            html = f.read()
        rewritten = re.sub(
            r'''(["'])/(?!Aeres/)(assets/|fonts/|icons/|__grok/)''',
            r'\1/Aeres/\2',
            html,
        )
        if rewritten != html:
            with open(p, "w", encoding="utf-8") as f:
                f.write(rewritten)

# Root-absolute font and asset urls in CSS. url(/fonts/…) 404s at the
# domain root; /Aeres/fonts/… is the file Pages actually serves.
# Quotes optional. Idempotent via the /Aeres/ lookahead.
for dirpath, _dirnames, filenames in os.walk(dist_dir):
    for filename in filenames:
        if not filename.endswith(".css"):
            continue
        p = os.path.join(dirpath, filename)
        with open(p, "r", encoding="utf-8") as f:
            css = f.read()
        rewritten = re.sub(
            r'''url\(\s*(['"]?)/(?!Aeres/)(assets/|fonts/|icons/)''',
            r'url(\1/Aeres/\2',
            css,
        )
        if rewritten != css:
            with open(p, "w", encoding="utf-8") as f:
                f.write(rewritten)

# 2. Rewrite manifest.webmanifest
mp = os.path.join(dist_dir, "manifest.webmanifest")
if os.path.exists(mp):
    with open(mp, "r", encoding="utf-8") as f:
        raw_manifest = f.read()
    m_data = json.loads(raw_manifest)
    m_data["start_url"] = "/Aeres/"
    m_data["scope"] = "/Aeres/"
    for icon in m_data.get("icons", []):
        s = icon.get("src", "")
        if s.startswith("/") and not s.startswith("/Aeres/"):
            icon["src"] = f"/Aeres{s}"
    manifest_out = json.dumps(m_data, indent=2)
    if manifest_out != raw_manifest:
        with open(mp, "w", encoding="utf-8") as f:
            f.write(manifest_out)

# 3. Inject the build manifest. sw.js resolves paths from its registration scope.
sp = os.path.join(dist_dir, "sw.js")
if not os.path.exists(sp):
    print("dist/sw.js is missing", file=sys.stderr)
    sys.exit(1)
with open(sp, "r", encoding="utf-8") as f:
    sw = f.read()
found = sw.count(PLACEHOLDER)
if found > 1:
    print(f"BUILD placeholder found {found} times, expected 1", file=sys.stderr)
    sys.exit(1)

index_path = os.path.join(dist_dir, "index.html")
if not os.path.exists(index_path):
    print("dist/index.html is missing", file=sys.stderr)
    sys.exit(1)
with open(index_path, "rb") as f:
    index_bytes = f.read()
index_html = index_bytes.decode("utf-8")

assets = []
assets_dir = os.path.join(dist_dir, "assets")
if os.path.isdir(assets_dir):
    for dirpath, _dirnames, filenames in os.walk(assets_dir):
        for filename in filenames:
            full = os.path.join(dirpath, filename)
            assets.append(os.path.relpath(full, dist_dir).replace(os.sep, "/"))
assets.sort()

def scope_relative(src):
    path = src.split("?", 1)[0].split("#", 1)[0]
    if path.startswith("http://") or path.startswith("https://"):
        path = re.sub(r"^https?://[^/]+", "", path)
    if path.startswith("/Aeres/"):
        path = path[len("/Aeres/"):]
    elif path.startswith("/"):
        path = path[1:]
    elif path.startswith("./"):
        path = path[2:]
    return path

module_srcs = []
for tag in re.findall(r"<script\b[^>]*>", index_html, flags=re.I):
    if not re.search(r"""type\s*=\s*["']module["']""", tag, flags=re.I):
        continue
    src_match = re.search(r"""src\s*=\s*["']([^"']+)["']""", tag, flags=re.I)
    if src_match:
        module_srcs.append(scope_relative(src_match.group(1)))
entry = next((src for src in module_srcs if re.search(r"(?:^|/)index(?:[-.]|$)", src)), None)
if entry is None and module_srcs:
    entry = module_srcs[0]
if not entry:
    print("module entry script not found in dist/index.html", file=sys.stderr)
    sys.exit(1)
if entry not in assets:
    print(f"ENTRY {entry} is not in BUILD_ASSETS", file=sys.stderr)
    sys.exit(1)

digest = hashlib.sha256()
digest.update(("\n".join(assets) + "\n").encode("utf-8"))
digest.update(index_bytes)
build_id = digest.hexdigest()[:12]
replacement = (
    "const BUILD_ASSETS = "
    + json.dumps(assets, separators=(",", ":"))
    + "; const BUILD_ID = "
    + json.dumps(build_id)
    + "; const ENTRY = "
    + json.dumps(entry)
    + ";"
)
sw_out = sw.replace(PLACEHOLDER, replacement, 1) if found == 1 else sw
if found == 0 and replacement not in sw_out:
    print("BUILD placeholder missing and dist/sw.js has a different manifest", file=sys.stderr)
    sys.exit(1)
if sw_out != sw:
    with open(sp, "w", encoding="utf-8") as f:
        f.write(sw_out)

# 4. Rewrite JS bundles
for js in glob.glob(os.path.join(dist_dir, "assets", "*.js")):
    with open(js, "r", encoding="utf-8") as f:
        orig_js = f.read()
    code_js = orig_js
    code_js = re.sub(
        r'''register\([`"']/sw\.js[`"'],\s*\{\s*scope:\s*[`"']/[^`"']*[`"']\s*\}\)''',
        'register("/Aeres/sw.js", { scope: "/Aeres/" })',
        code_js
    )
    code_js = re.sub(
        r'''serviceWorker\.register\([`"']/sw\.js[`"']''',
        'serviceWorker.register("/Aeres/sw.js"',
        code_js
    )
    # Vite's preload helper turns a relative "assets/*.js" dep into a
    # root-absolute "/assets/*.js" URL via `return "/" + dep`.
    code_js = code_js.replace("return`/`+", "return`/Aeres/`+")
    code_js = code_js.replace('return"/"+', 'return"/Aeres/"+')
    code_js = code_js.replace("return'/'+", "return'/Aeres/'+")
    code_js = re.sub(r'(?<!/Aeres)([`"\'])/assets/', r'\1/Aeres/assets/', code_js)
    if code_js != orig_js:
        with open(js, "w", encoding="utf-8") as f:
            f.write(code_js)

print(f"Successfully rewrote subpath links for /Aeres/ ({len(assets)} assets, {build_id}, entry {entry})")
