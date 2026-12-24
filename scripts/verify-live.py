#!/usr/bin/env python3
"""逐字节核对工具：本地目录 vs 线上 URL / vs GitHub 仓库 tree。

手册 3.2 部署验法：线上文件和本地逐字节核对（字节数+diff），不许只看
“推上去了”。deploy.py 部署后自动跑 URL 核对；本工具供随时独立复核：

  # 线上 Pages vs 本地 dist（每个文件 sha256 对比）
  python3 scripts/verify-live.py --url https://<owner>.github.io/gearforge-defense/ --dir dist

  # 仓库 gh-pages 分支 tree vs 本地 dist（git blob sha1 对比，不下载文件体）
  python3 scripts/verify-live.py --repo <owner>/gearforge-defense --branch gh-pages --dir dist

  # 仓库 main 分支 vs 本地 source（自动套用 deploy.py 的排除规则）
  python3 scripts/verify-live.py --repo <owner>/gearforge-defense --branch main --source

  # 不联网自检：打印本地清单与哈希
  python3 scripts/verify-live.py --dir dist --dry-run

退出码：0 全部一致；1 有不一致/缺失/多余；2 用法或网络错误。
仓库核对优先走保险库 PAT（custom.github-pat），拿不到则匿名读公开仓库。
"""
import argparse
import hashlib
import json
import os
import sys
import urllib.error
import urllib.parse
import urllib.request

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, ROOT)
import deploy as deploy_mod  # noqa: E402  复用排除规则与清单逻辑，防口径漂移


def local_rows(args):
    if args.source:
        files, _ = deploy_mod.source_files()
    else:
        base = os.path.join(ROOT, args.dir) if not os.path.isabs(args.dir) else args.dir
        if not os.path.isdir(base):
            raise SystemExit(f"error: dir not found: {base}")
        files, skipped = deploy_mod.collect(base)
        if skipped:
            print(f"note: excluded by suffix rule: {', '.join(skipped)}")
    rows = {}
    for rel, full in files:
        data = open(full, "rb").read()
        rows[rel] = {
            "size": len(data),
            "sha256": hashlib.sha256(data).hexdigest(),
            # git blob sha1：sha1("blob <size>\\0" + data)
            "blob": hashlib.sha1(b"blob %d\0" % len(data) + data).hexdigest(),
        }
    return rows


def verify_url(url, rows):
    bad = []
    for rel, meta in sorted(rows.items()):
        target = url.rstrip("/") + "/" + urllib.parse.quote(rel)
        req = urllib.request.Request(target, headers={"Cache-Control": "no-cache"})
        try:
            with urllib.request.urlopen(req, timeout=30) as resp:
                data = resp.read()
        except Exception as e:  # noqa: BLE001
            bad.append((rel, f"fetch failed: {e}"))
            continue
        if len(data) != meta["size"]:
            bad.append((rel, f"size online {len(data)}B != local {meta['size']}B"))
        elif hashlib.sha256(data).hexdigest() != meta["sha256"]:
            bad.append((rel, "sha256 differs (same size, different bytes)"))
    return bad


def github_get(path):
    """优先保险库 PAT，失败回退匿名（公开仓库够用）。"""
    url = "https://api.github.com" + path
    try:
        sys.path.insert(0, "/opt/muse/skills/custom-connector-setup/bin")
        from dynamic_credentials import add_surrogate_to_request, read_json_response
        req = urllib.request.Request(url)
        req.add_header("Accept", "application/vnd.github+json")
        add_surrogate_to_request(req, deploy_mod.CRED, allowed_hosts=deploy_mod.HOSTS)
        with urllib.request.urlopen(req, timeout=30) as resp:
            return read_json_response(resp)
    except Exception:  # noqa: BLE001 - 匿名兜底
        req = urllib.request.Request(url, headers={"Accept": "application/vnd.github+json"})
        with urllib.request.urlopen(req, timeout=30) as resp:
            return json.loads(resp.read().decode())


def verify_repo(repo, branch, rows):
    tree = github_get(f"/repos/{repo}/git/trees/{branch}?recursive=1")
    if tree.get("truncated"):
        print("warning: GitHub tree truncated, comparison may be incomplete")
    remote = {e["path"]: e["sha"] for e in tree.get("tree", []) if e["type"] == "blob"}
    bad = []
    for rel, meta in sorted(rows.items()):
        if rel not in remote:
            bad.append((rel, "missing in repo branch"))
        elif remote[rel] != meta["blob"]:
            bad.append((rel, f"blob sha differs: repo {remote[rel][:10]} != local {meta['blob'][:10]}"))
    for rel in sorted(remote):
        if rel not in rows:
            bad.append((rel, "extra file in repo branch (not in local set)"))
    return bad


def main(argv=None):
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--dir", default="dist", help="本地目录（默认 dist）")
    ap.add_argument("--source", action="store_true",
                    help="本地集 = deploy.py 的 source 清单（main 分支口径）")
    ap.add_argument("--url", help="线上基址，逐文件下载比 sha256")
    ap.add_argument("--repo", help="owner/repo，比对分支 tree 的 blob sha")
    ap.add_argument("--branch", default="gh-pages", help="仓库分支（默认 gh-pages）")
    ap.add_argument("--dry-run", action="store_true", help="不联网，只打印本地清单")
    args = ap.parse_args(argv)

    rows = local_rows(args)
    total = sum(m["size"] for m in rows.values())
    print(f"local: {len(rows)} files, {total / 1048576:.2f}MB"
          + (" (source set)" if args.source else f" ({args.dir})"))
    if args.dry_run:
        for rel, m in sorted(rows.items()):
            print(f"  {rel} {m['size']}B sha256={m['sha256'][:12]} blob={m['blob'][:10]}")
        print("dry-run OK (no network)")
        return 0
    if not args.url and not args.repo:
        ap.error("need --url and/or --repo (or --dry-run)")

    failed = False
    if args.url:
        bad = verify_url(args.url, rows)
        if bad:
            failed = True
            print(f"URL MISMATCH {args.url}: {len(bad)}/{len(rows)} files differ")
            for rel, why in bad:
                print(f"  {rel}: {why}")
        else:
            print(f"URL OK: {len(rows)} files byte-identical at {args.url}")
    if args.repo:
        try:
            bad = verify_repo(args.repo, args.branch, rows)
        except urllib.error.HTTPError as e:
            print(f"error: GitHub API HTTP {e.code} for {args.repo}@{args.branch}")
            return 2
        if bad:
            failed = True
            print(f"REPO MISMATCH {args.repo}@{args.branch}: {len(bad)} entries differ")
            for rel, why in bad:
                print(f"  {rel}: {why}")
        else:
            print(f"REPO OK: {args.repo}@{args.branch} tree matches local set exactly")
    return 1 if failed else 0


if __name__ == "__main__":
    sys.exit(main())
