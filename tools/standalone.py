"""Bundle the game, or the inherited Frakture lab with --lab, for offline use."""
import argparse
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


def build(game=True):
    MODULES.clear()
    entry = "src/game/main.js" if game else "src/app.js"
    module(entry)
    if not game:
        module("src/worker.js")
    html = read("index.html" if game else "lab.html")
    logo = base64.b64encode(read("badge.svg" if game else "mark.svg").encode()).decode()
    html = html.replace("./badge.svg" if game else "./mark.svg", "data:image/svg+xml;base64," + logo)
    css = "css/game.css" if game else "css/app.css"
    html = html.replace(f'<link rel="stylesheet" href="./{css}">', '<style>\n' + read(css) + '\n</style>')
    html = re.sub(r'<script type="importmap">.*?</script>', '', html, flags=re.S)
    data = json.dumps(MODULES, ensure_ascii=False).replace('<', r'\u003c')
    bootstrap = r"""<script type="module">
const modules = MODULE_DATA;
const urls = {};
for (const [key, source] of Object.entries(modules)) {
  const js = source.replace(/"@local\/([^"]+)"/g, (_, dep) => JSON.stringify(urls[dep]));
  urls[key] = URL.createObjectURL(new Blob([js], {type:'text/javascript'}));
}
"""
    if not game:
        notes = json.dumps(read('MODEL.md'), ensure_ascii=False).replace('<', r'\u003c')
        bootstrap += r"""globalThis.fraktureWorkerURL = urls['src/worker.js'];
document.querySelector('a[href="./MODEL.md"]').href = URL.createObjectURL(
  new Blob([MODEL_NOTES], {type:'text/plain;charset=utf-8'})
);
""".replace('MODEL_NOTES', notes)
    bootstrap += f"await import(urls['{entry}']);\n</script>"
    bootstrap = bootstrap.replace('MODULE_DATA', data)
    html = html.replace(f'<script type="module" src="./{entry}"></script>', bootstrap)
    html = html.replace('</head>', '<!--\n' + read('vendor/three/LICENSE') + '\n-->\n</head>')
    output = ROOT / 'dist' / ('SeeWhatHappensLarry.html' if game else 'frakture.html')
    output.parent.mkdir(exist_ok=True)
    output.write_text(html, encoding="utf-8")
    print(f"Packed {len(MODULES)} modules into {output}")


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--lab', action='store_true', help='bundle the original Frakture simulator')
    build(game=not parser.parse_args().lab)
