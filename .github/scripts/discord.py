"""Send one Discord embed from trusted GitHub event metadata."""
import json
import os
import re
import urllib.request
from http.client import HTTPSConnection
from pathlib import Path
from urllib.parse import quote, urlencode

REPO = "gymtracksaas/gymsas"
FAILED = {"failure", "timed_out", "startup_failure"}


def api(path, **params):
    if not re.fullmatch(
        r"actions/runs/[0-9]+/attempts/[0-9]+(?:/jobs)?|actions/workflows/[0-9]+/runs"
        r"|releases|commits/prod-v[0-9]+(?:[.][0-9]+)*", path
    ):
        raise ValueError("Unexpected GitHub endpoint")
    target = f"/repos/{REPO}/{quote(path, safe='/')}"
    if params:
        target += "?" + urlencode(params)
    connection = HTTPSConnection("api.github.com", timeout=15)
    try:
        connection.request("GET", target, headers={
            "Authorization": "Bearer " + os.environ["GH_TOKEN"],
            "Accept": "application/vnd.github+json",
            "User-Agent": "GymTrack-GitHub/1.0",
        })
        with connection.getresponse() as response:
            if response.status != 200:
                raise RuntimeError(f"GitHub API failed ({response.status})")
            return json.load(response)
    finally:
        connection.close()


def recovered(run):
    prefix = f"actions/runs/{int(run['id'])}/attempts/"
    for attempt in range(run["run_attempt"] - 1, 0, -1):
        result = api(prefix + str(attempt))["conclusion"]
        if result in FAILED or result == "success":
            return result in FAILED
    history = api(f"actions/workflows/{int(run['workflow_id'])}/runs",
                  branch=run["head_branch"], event=run["event"], status="completed", per_page=100)
    for old in history["workflow_runs"]:
        if old["run_number"] >= run["run_number"] or (old["head_repository"] or {}).get("id") != (run["head_repository"] or {}).get("id"):
            continue
        if old["conclusion"] in FAILED or old["conclusion"] == "success":
            return old["conclusion"] in FAILED
    return False


def route(event):
    if "pull_request" in event:
        pr = event["pull_request"]
        if event["action"] == "opened":
            key, title, actor = "OPENED", "🔵 PR opened", pr["user"]
        elif event["action"] == "closed" and pr["merged"]:
            key, title, actor = "MERGED", "🟣 PR merged", pr["merged_by"]
        else:
            return
        return key, f"{title} #{pr['number']}", f"{actor['login']} → {pr['base']['ref']} · {pr['title']}", pr["html_url"]
    if "workflow_run" not in event:
        if event.get("ref") == "refs/heads/develop" and event.get("head_commit"):
            subject = event["head_commit"]["message"].split("\n")[0]
            return "DEVELOP", "🟢 Pushed to develop", f"{event['sender']['login']} · {subject}", event["compare"]
        return
    run = event["workflow_run"]
    result = run["conclusion"]
    if result not in FAILED and result != "success":
        return
    detail = f"{run['head_branch']} · {run['head_sha'][:8]} · {run['display_title']}"
    if run["name"] == "GymTrack release" and run["event"] == "push" and run["head_branch"] == "main":
        jobs = api(f"actions/runs/{int(run['id'])}/attempts/{int(run['run_attempt'])}/jobs", per_page=100)
        production = next((j for j in jobs["jobs"] if j["name"] == "production"), None)
        if production and production["conclusion"] in FAILED:
            return "DEPLOY_FAILED", "🚨 Production deployment failed", detail, production["html_url"]
        if production and production["conclusion"] == "success" and result == "success":
            releases = api("releases", per_page=20)
            for release in releases:
                if release["tag_name"].startswith("prod-v") and not release["draft"]:
                    tag = release["tag_name"]
                    if re.fullmatch(r"prod-v[0-9.]+", tag) and api(f"commits/{tag}")["sha"] == run["head_sha"]:
                        return "RELEASED", f"🚀 Production released · {tag}", detail, release["html_url"]
            raise RuntimeError("No published release matches the deployed commit")
        if result == "success":
            return
    if result in FAILED:
        return "FAILED", "🔴 CI failed", detail, run["html_url"]
    if recovered(run):
        return "RECOVERED", "✅ CI recovered", detail, run["html_url"]


def send(notification):
    key, title, detail, link = notification
    url = os.environ["DISCORD_" + key].strip()
    if not re.fullmatch(r"https://discord\.com/api/webhooks/\d+/[\w-]+", url):
        raise ValueError(f"Check DISCORD_{key}")
    text = re.sub(r"https?://\S+", "[link removed]", " ".join(detail.split()))[:500]
    embed = dict(title=title, description=text.replace("`", "'"), url=link)
    payload = json.dumps({"embeds": [embed], "allowed_mentions": {"parse": []}}).encode()
    request = urllib.request.Request(url + "?wait=true", payload,
                                     {"Content-Type": "application/json", "User-Agent": "GymTrack-GitHub/1.0"})
    try:
        with urllib.request.urlopen(request, timeout=15) as response:
            json.load(response)
    except Exception as error:
        raise RuntimeError(f"Discord {key} delivery failed ({getattr(error, 'code', 'network')})") from None


if __name__ == "__main__":
    notification = route(json.loads(Path(os.environ["GITHUB_EVENT_PATH"]).read_text()))
    if notification:
        send(notification)
