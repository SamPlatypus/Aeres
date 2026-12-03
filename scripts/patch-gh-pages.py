import os
import re
import json
import glob

dist_dir = "dist"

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

# 2. Rewrite manifest.webmanifest
mp = os.path.join(dist_dir, "manifest.webmanifest")
if os.path.exists(mp):
    with open(mp, "r", encoding="utf-8") as f:
        m_data = json.load(f)
    m_data["start_url"] = "/Aeres/"
    m_data["scope"] = "/Aeres/"
    for icon in m_data.get("icons", []):
        s = icon.get("src", "")
        if s.startswith("/") and not s.startswith("/Aeres/"):
            icon["src"] = f"/Aeres{s}"
    with open(mp, "w", encoding="utf-8") as f:
        json.dump(m_data, f, indent=2)

# 3. Rewrite sw.js
sp = os.path.join(dist_dir, "sw.js")
if os.path.exists(sp):
    with open(sp, "r", encoding="utf-8") as f:
        sw = f.read()
    sw = re.sub(r'''["']/(manifest\.webmanifest|favicon\.svg|icons/|fonts/)''', r'"/Aeres/\1', sw)
    sw = sw.replace('"/"', '"/Aeres/"')
    sw = sw.replace("'//'", "'/Aeres/'")
    sw = sw.replace('pathname === "/sw.js"', 'pathname === "/Aeres/sw.js"')
    with open(sp, "w", encoding="utf-8") as f:
        f.write(sw)

# 4. Rewrite JS bundles
for js in glob.glob(os.path.join(dist_dir, "assets", "*.js")):
    with open(js, "r", encoding="utf-8") as f:
        code_js = f.read()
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
    with open(js, "w", encoding="utf-8") as f:
        f.write(code_js)

print("Successfully rewrote subpath links for /Aeres/")
