"""The build's root files (icons, manifest, index.html) keep their names across deploys, so they must be revalidated, not
heuristically cached: a phone kept the old app icon for days after a logo change."""
from starlette.testclient import TestClient
from fastapi import FastAPI

from app.main import _root_file


def _client(tmp_path):
    (tmp_path / "index.html").write_text("<html>app</html>")
    (tmp_path / "icon-192.png").write_bytes(b"png")
    app = FastAPI()

    @app.get("/{path:path}")
    def spa(path: str):
        return _root_file(str(tmp_path), path)

    return TestClient(app)


def test_root_files_are_revalidated_on_every_use(tmp_path):
    r = _client(tmp_path).get("/icon-192.png")
    assert r.status_code == 200 and r.content == b"png"
    assert r.headers["cache-control"] == "no-cache"
    assert r.headers["etag"]  # so no-cache costs a 304, not a download


def test_app_routes_fall_back_to_index_html_and_are_revalidated_too(tmp_path):
    r = _client(tmp_path).get("/props")
    assert r.status_code == 200 and "app" in r.text
    assert r.headers["cache-control"] == "no-cache"
