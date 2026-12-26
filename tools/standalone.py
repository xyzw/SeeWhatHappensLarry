"""Build a double-clickable Frakture HTML file with the local modules and worker."""
import base64
import json
import re
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
MODULES = {}
# Frakture and the vendored Three.js use static named and namespace imports.
# Keep separate ES modules so local variables and exports retain their scope.
FROM = re.compile(r"^((?:import|export)\s+(?:\* as \w+|\{[^{}]*\})\s+from\s+)(['\"])(.*?)\2", re.M)


def read(name):
    return (ROOT / name).read_text(encoding="utf-8")


def module(name):
    if name in MODULES:
        return name

    def link(match):
        path = match[3]
        if path == "three":
            dep = "vendor/three/three.module.js"
        elif path.startswith("three/addons/"):
            dep = "vendor/" + path
        else:
            dep = (ROOT / name).parent.joinpath(path).resolve().relative_to(ROOT).as_posix()
        return match[1] + '"@local/' + module(dep) + '"'

    source = FROM.sub(link, read(name))
    # Blob modules have no relative base. Resolve the worker separately once
    # both entry points have been assembled, before starting the app.
    if name == "src/engine.js":
        source = source.replace("new URL('./worker.js', import.meta.url)", "globalThis.fraktureWorkerURL")
    MODULES[name] = source
    return name


def build():
    module("src/app.js")
    module("src/worker.js")
    html = read("index.html")
    logo = base64.b64encode(read("mark.svg").encode()).decode()
    html = html.replace("./mark.svg", "data:image/svg+xml;base64," + logo)
    html = html.replace('<link rel="stylesheet" href="./css/app.css">', '<style>\n' + read("css/app.css") + '\n</style>')
    html = re.sub(r'<script type="importmap">.*?</script>', '', html, flags=re.S)
    data = json.dumps(MODULES, ensure_ascii=False).replace('<', r'\u003c')
    notes = json.dumps(read("MODEL.md"), ensure_ascii=False).replace('<', r'\u003c')
    bootstrap = r"""<script type="module">
const modules = MODULE_DATA;
const urls = {};
for (const [key, source] of Object.entries(modules)) {
  const js = source.replace(/"@local\/([^"]+)"/g, (_, dep) => JSON.stringify(urls[dep]));
  urls[key] = URL.createObjectURL(new Blob([js], {type:'text/javascript'}));
}
globalThis.fraktureWorkerURL = urls['src/worker.js'];
document.querySelector('a[href="./MODEL.md"]').href = URL.createObjectURL(
  new Blob([MODEL_NOTES], {type:'text/plain;charset=utf-8'})
);
await import(urls['src/app.js']);
</script>"""
    bootstrap = bootstrap.replace("MODEL_NOTES", notes).replace("MODULE_DATA", data)
    html = html.replace('<script type="module" src="./src/app.js"></script>', bootstrap)
    html = html.replace('</head>', '<!--\n' + read('vendor/three/LICENSE') + '\n-->\n</head>')
    output = ROOT / 'dist' / 'frakture.html'
    output.parent.mkdir(exist_ok=True)
    output.write_text(html, encoding="utf-8")
    print(f"Packed {len(MODULES)} modules into {output}")


if __name__ == '__main__':
    build()
