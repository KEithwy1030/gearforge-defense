#!/usr/bin/env python3
"""Deploy Gearforge Defense: source -> main, dist -> gh-pages, enable Pages.
Auth via vault PAT surrogate (custom.github-pat), same pattern as connector gh.py.
"""
import base64
import json
import os
import sys
import urllib.error
import urllib.request

sys.path.insert(0, "/opt/muse/skills/custom-connector-setup/bin")
from dynamic_credentials import add_surrogate_to_request, read_json_response  # noqa: E402

CRED = "custom.github-pat"
HOSTS = ["api.github.com"]
BASE = "https://api.github.com"
ROOT = os.path.dirname(os.path.abspath(__file__))
REPO = "gearforge-defense"


def call(method, path, payload=None, ok_codes=()):
    import http.client
    import time

    url = BASE + path
    data = json.dumps(payload).encode() if payload is not None else None
    last_err = None
    for attempt in range(4):
        req = urllib.request.Request(url, data=data, method=method.upper())
        req.add_header("Accept", "application/vnd.github+json")
        req.add_header("X-GitHub-Api-Version", "2022-11-28")
        if data:
            req.add_header("Content-Type", "application/json")
        add_surrogate_to_request(req, CRED, allowed_hosts=HOSTS)
        try:
            with urllib.request.urlopen(req, timeout=60) as resp:
                if resp.status == 204:
                    return {"ok": True, "status": 204}
                return read_json_response(resp)
        except urllib.error.HTTPError as e:
            if e.code in ok_codes:
                return {"ok": False, "status": e.code}
            if e.code >= 500 and attempt < 3:
                last_err = e
                time.sleep(2 * (attempt + 1))
                continue
            body = e.read().decode("utf-8", "replace")[:500]
            raise SystemExit(f"error: {method} {path} HTTP {e.code}: {body}")
        except (http.client.RemoteDisconnected, urllib.error.URLError, TimeoutError) as e:
            last_err = e
            if attempt < 3:
                time.sleep(2 * (attempt + 1))
                continue
            raise SystemExit(f"error: {method} {path} network: {e}")
    raise SystemExit(f"error: {method} {path} retries exhausted: {last_err}")


def collect(base, skip_dirs=(), skip_files=()):
    out = []
    for dirpath, dirnames, filenames in os.walk(base):
        dirnames[:] = [d for d in dirnames if d not in skip_dirs]
        for fn in filenames:
            full = os.path.join(dirpath, fn)
            rel = os.path.relpath(full, base)
            if rel in skip_files:
                continue
            out.append((rel.replace(os.sep, "/"), full))
    return sorted(out)


def push_tree(owner, files, branch, message):
    tree_items = []
    for rel, full in files:
        with open(full, "rb") as f:
            content = base64.b64encode(f.read()).decode()
        blob = call("POST", f"/repos/{owner}/{REPO}/git/blobs",
                    {"content": content, "encoding": "base64"})
        tree_items.append({"path": rel, "mode": "100644",
                           "type": "blob", "sha": blob["sha"]})
    tree = call("POST", f"/repos/{owner}/{REPO}/git/trees",
                {"tree": tree_items})
    ref = call("GET", f"/repos/{owner}/{REPO}/git/ref/heads/{branch}",
               ok_codes=(404,))
    parents = [ref["object"]["sha"]] if ref.get("object") else []
    commit = call("POST", f"/repos/{owner}/{REPO}/git/commits",
                  {"message": message, "tree": tree["sha"], "parents": parents})
    if parents:
        call("PATCH", f"/repos/{owner}/{REPO}/git/refs/heads/{branch}",
             {"sha": commit["sha"], "force": True})
    else:
        call("POST", f"/repos/{owner}/{REPO}/git/refs",
             {"ref": f"refs/heads/{branch}", "sha": commit["sha"]})
    print(f"{branch}: {len(files)} files -> {commit['sha'][:10]}")



def dry_run():
    """参数自检：不联网、不建仓。校验仓库名/分支/待推文件清单。"""
    assert REPO == "gearforge-defense", REPO
    assert CRED == "custom.github-pat", CRED
    assert HOSTS == ["api.github.com"], HOSTS
    source = collect(ROOT, skip_dirs=("node_modules", "dist", "assets-raw", "__pycache__", ".git"),
                     skip_files=("deploy.py",))
    source.append(("deploy.py", os.path.join(ROOT, "deploy.py")))
    dist_dir = os.path.join(ROOT, "dist")
    dist = collect(dist_dir) if os.path.isdir(dist_dir) else []
    print(f"dry-run OK: repo={REPO} cred={CRED} hosts={HOSTS}")
    print(f"  main (source): {len(source)} files")
    for rel, _ in source:
        print(f"    {rel}")
    print(f"  gh-pages (dist): {len(dist)} files" + ("" if dist else "  [dist missing - run npm run build first]"))
    print("  pages: POST /repos/<owner>/gearforge-defense/pages {branch: gh-pages, path: /}")
    print("  URL: https://<owner>.github.io/gearforge-defense/")
    return 0 if dist else 1


def main():
    owner = call("GET", "/user")["login"]
    print("owner:", owner)
    r = call("POST", "/user/repos",
             {"name": REPO, "private": False, "auto_init": True,
              "description": "Gearforge Defense - steampunk tower defense (Phaser + TypeScript)"},
             ok_codes=(422,))
    print("repo:", "created" if r.get("id") else "already exists")

    source = collect(ROOT, skip_dirs=("node_modules", "dist", "assets-raw", "__pycache__", ".git"),
                     skip_files=("deploy.py",))
    # deploy.py itself belongs in source too
    source.append(("deploy.py", os.path.join(ROOT, "deploy.py")))
    push_tree(owner, source, "main", "Gearforge Defense source")

    dist = collect(os.path.join(ROOT, "dist"))
    push_tree(owner, dist, "gh-pages", "Gearforge Defense build")

    pages = call("POST", f"/repos/{owner}/{REPO}/pages",
                 {"source": {"branch": "gh-pages", "path": "/"}},
                 ok_codes=(409,))
    print("pages:", pages.get("html_url") or pages)
    print(f"URL: https://{owner.lower()}.github.io/{REPO}/")


if __name__ == "__main__":
    if "--dry-run" in sys.argv:
        sys.exit(dry_run())
    main()
