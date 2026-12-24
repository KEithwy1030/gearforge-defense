#!/usr/bin/env python3
"""Deploy Gearforge Defense: source -> main, dist -> gh-pages, enable Pages.
Auth via vault PAT surrogate (custom.github-pat), same pattern as connector gh.py.

验收基建轮（2026-12-24）改动：
- source 收集跳过 shots/covers/crazygames-single/assets-raw/node_modules/dist/
  __pycache__/.git/_snapshots 等大文件目录，以及 *.zip 等压缩包/大媒体后缀；
  单文件与总量超限直接报错，不再把 170MB 截图推上 main。
- 部署后验活钩子：轮询 GitHub Pages 线上文件，与本地 dist 逐字节（sha256）
  核对，全部一致才算部署成功；--no-verify 可跳过（不推荐）。
- 独立核对工具见 scripts/verify-live.py（线上 URL / 仓库 tree 两种核对）。
用法：
  python3 deploy.py --dry-run     # 不联网，打印待推清单与排除项
  python3 deploy.py               # 部署 + 验活
  python3 deploy.py --no-verify   # 部署但跳过验活
"""
import argparse
import base64
import hashlib
import json
import os
import sys
import time
import urllib.error
import urllib.parse
import urllib.request

sys.path.insert(0, "/opt/muse/skills/custom-connector-setup/bin")
from dynamic_credentials import add_surrogate_to_request, read_json_response  # noqa: E402

CRED = "custom.github-pat"
HOSTS = ["api.github.com"]
BASE = "https://api.github.com"
ROOT = os.path.dirname(os.path.abspath(__file__))
REPO = "gearforge-defense"

# source(main) 不推的目录：截图/封面/单文件包/原始素材/依赖/构建产物/快照
SOURCE_SKIP_DIRS = (
    "node_modules", "dist", "assets-raw", "__pycache__", ".git",
    "shots", "covers", "crazygames-single", "_snapshots", "snapshots",
)
# 不推的后缀：压缩包与大媒体（zip 包走 CrazyGames 后台，不进 git）
SKIP_SUFFIXES = (".zip", ".tar", ".gz", ".tgz", ".7z", ".rar",
                 ".mp4", ".mov", ".psd", ".pyc")
MAX_FILE_BYTES = 25 * 1024 * 1024      # 单文件上限，超了先想清楚再推
MAX_SOURCE_BYTES = 50 * 1024 * 1024    # source 总量上限
MAX_DIST_BYTES = 50 * 1024 * 1024      # dist 总量上限（CrazyGames 初始下载线）


def call(method, path, payload=None, ok_codes=()):
    import http.client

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
    """收集待推文件，返回 (files, skipped)；skipped 记录被排除的相对路径。"""
    out, skipped = [], []
    for dirpath, dirnames, filenames in os.walk(base):
        kept = []
        for d in dirnames:
            if d in skip_dirs:
                skipped.append(os.path.relpath(os.path.join(dirpath, d), base) + "/")
            else:
                kept.append(d)
        dirnames[:] = kept
        for fn in filenames:
            full = os.path.join(dirpath, fn)
            rel = os.path.relpath(full, base).replace(os.sep, "/")
            if rel in skip_files:
                continue
            if fn.lower().endswith(SKIP_SUFFIXES):
                skipped.append(rel)
                continue
            out.append((rel, full))
    return sorted(out), sorted(skipped)


def manifest(files):
    """[(rel, size, sha256)]，验活与 dry-run 共用。"""
    rows = []
    for rel, full in files:
        data = open(full, "rb").read()
        rows.append((rel, len(data), hashlib.sha256(data).hexdigest()))
    return rows


def check_sizes(label, rows, max_total):
    total = sum(size for _, size, _ in rows)
    for rel, size, _ in rows:
        if size > MAX_FILE_BYTES:
            raise SystemExit(
                f"error: {label} file too large: {rel} {size / 1048576:.1f}MB "
                f"> {MAX_FILE_BYTES / 1048576:.0f}MB cap (exclude it or shrink it)")
    if total > max_total:
        raise SystemExit(
            f"error: {label} total {total / 1048576:.1f}MB > {max_total / 1048576:.0f}MB cap")
    return total


def source_files():
    files, skipped = collect(ROOT, skip_dirs=SOURCE_SKIP_DIRS,
                             skip_files=("deploy.py",))
    files.append(("deploy.py", os.path.join(ROOT, "deploy.py")))
    return sorted(files), skipped


def dist_files():
    dist_dir = os.path.join(ROOT, "dist")
    if not os.path.isdir(dist_dir):
        return [], []
    return collect(dist_dir)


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
    return commit["sha"]


def verify_live(url, files, timeout_s=240, interval_s=10):
    """部署后验活：线上每个文件与本地 dist 逐字节核对（sha256）。
    Pages 有传播延迟，整轮不一致就等 interval 再查，直到 timeout。"""
    rows = manifest(files)
    deadline = time.time() + timeout_s
    round_no = 0
    while True:
        round_no += 1
        bad = []
        for rel, size, sha in rows:
            target = url.rstrip("/") + "/" + urllib.parse.quote(rel)
            req = urllib.request.Request(target + f"?v={int(time.time())}",
                                         headers={"Cache-Control": "no-cache"})
            try:
                with urllib.request.urlopen(req, timeout=30) as resp:
                    data = resp.read()
            except Exception as e:  # noqa: BLE001 - 验活要报全，不中断整轮
                bad.append((rel, f"fetch failed: {e}"))
                continue
            if len(data) != size or hashlib.sha256(data).hexdigest() != sha:
                bad.append((rel, f"online {len(data)}B != local {size}B"))
        if not bad:
            print(f"verify OK: {len(rows)} files byte-identical at {url} "
                  f"(round {round_no})")
            return True
        print(f"verify round {round_no}: {len(bad)}/{len(rows)} mismatch, "
              f"e.g. {bad[0][0]} ({bad[0][1]})")
        if time.time() + interval_s > deadline:
            print("verify FAILED: online files still differ from local dist:")
            for rel, why in bad:
                print(f"  {rel}: {why}")
            return False
        time.sleep(interval_s)


def dry_run():
    """参数自检：不联网、不建仓。校验仓库名/分支/待推文件清单与排除项。"""
    assert REPO == "gearforge-defense", REPO
    assert CRED == "custom.github-pat", CRED
    assert HOSTS == ["api.github.com"], HOSTS
    source, skipped = source_files()
    srows = manifest(source)
    stotal = check_sizes("source", srows, MAX_SOURCE_BYTES)
    # 排除项断言：大文件目录与 zip 绝不能进待推清单
    for rel, _, _ in srows:
        top = rel.split("/")[0]
        assert top not in SOURCE_SKIP_DIRS, f"excluded dir leaked into source: {rel}"
        assert not rel.lower().endswith(SKIP_SUFFIXES), f"archive leaked: {rel}"
    dist, dist_skipped = dist_files()
    drows = manifest(dist)
    dtotal = check_sizes("dist", drows, MAX_DIST_BYTES) if dist else 0
    print(f"dry-run OK: repo={REPO} cred={CRED} hosts={HOSTS}")
    print(f"  main (source): {len(source)} files, {stotal / 1048576:.2f}MB")
    for rel, size, _ in srows:
        print(f"    {rel} ({size}B)")
    print(f"  excluded from source ({len(skipped)}): {', '.join(skipped) or 'none'}")
    print(f"  gh-pages (dist): {len(dist)} files, {dtotal / 1048576:.2f}MB"
          + ("" if dist else "  [dist missing - run npm run build first]"))
    if dist_skipped:
        print(f"  excluded from dist: {', '.join(dist_skipped)}")
    print("  pages: POST /repos/<owner>/gearforge-defense/pages {branch: gh-pages, path: /}")
    print("  URL: https://<owner>.github.io/gearforge-defense/")
    print("  post-deploy: verify_live() byte-compare dist vs Pages (skip with --no-verify)")
    return 0 if dist else 1


def main(argv=None):
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--dry-run", action="store_true", help="不联网，只打印待推清单")
    ap.add_argument("--no-verify", action="store_true", help="跳过部署后逐字节验活")
    ap.add_argument("--verify-timeout", type=int, default=240,
                    help="验活最长等待秒数（Pages 传播延迟）")
    args = ap.parse_args(argv)
    if args.dry_run:
        return dry_run()

    # 先本地校验再联网：dist 缺失/超限时不建仓、不推一半
    source, skipped = source_files()
    check_sizes("source", manifest(source), MAX_SOURCE_BYTES)
    dist, _ = dist_files()
    if not dist:
        raise SystemExit("error: dist/ missing or empty - run npm run build first")
    check_sizes("dist", manifest(dist), MAX_DIST_BYTES)
    print(f"source excludes: {', '.join(skipped) or 'none'}")

    owner = call("GET", "/user")["login"]
    print("owner:", owner)
    r = call("POST", "/user/repos",
             {"name": REPO, "private": False, "auto_init": True,
              "description": "Gearforge Defense - steampunk tower defense (Phaser + TypeScript)"},
             ok_codes=(422,))
    print("repo:", "created" if r.get("id") else "already exists")

    push_tree(owner, source, "main", "Gearforge Defense source")
    push_tree(owner, dist, "gh-pages", "Gearforge Defense build")

    pages = call("POST", f"/repos/{owner}/{REPO}/pages",
                 {"source": {"branch": "gh-pages", "path": "/"}},
                 ok_codes=(409,))
    url = f"https://{owner.lower()}.github.io/{REPO}/"
    print("pages:", pages.get("html_url") or pages)
    print(f"URL: {url}")
    if args.no_verify:
        print("verify skipped (--no-verify): online build NOT byte-checked")
        return 0
    return 0 if verify_live(url, dist, timeout_s=args.verify_timeout) else 1


if __name__ == "__main__":
    sys.exit(main())
