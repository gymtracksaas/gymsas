import unittest
from unittest.mock import patch

import discord


class Routing(unittest.TestCase):
    def setUp(self):
        self.run_data = dict(id=1, name="GymTrack CI", run_attempt=1, run_number=3,
                             workflow_id=12, head_repository={"id": 2}, event="push",
                             head_branch="develop", head_sha="abc", display_title="fix",
                             conclusion="success", html_url="run")

    @patch("discord.HTTPSConnection")
    def test_api_rejects_unexpected_endpoints_before_connecting(self, connection):
        for path in ("../secrets", "releases?redirect=1", "actions/runs/1/attempts/1/../jobs",
                     "commits/prod-v1%2F..", "issues"):
            with self.assertRaises(ValueError):
                discord.api(path)
        connection.assert_not_called()

    def test_push(self):
        event = dict(ref="refs/heads/develop", head_commit={"message": "fix"},
                     sender={"login": "dev"}, compare="diff")
        self.assertEqual(discord.route(event)[0], "DEVELOP")
        self.assertIsNone(discord.route(dict(event, ref="refs/heads/main")))

    def test_pr(self):
        pr = dict(number=4, user={"login": "dev"}, merged_by={"login": "owner"},
                  base={"ref": "develop"}, title="fix", html_url="pr", merged=False)
        self.assertEqual(discord.route(dict(action="opened", pull_request=pr))[0], "OPENED")
        self.assertIsNone(discord.route(dict(action="closed", pull_request=pr)))
        pr["merged"] = True
        self.assertEqual(discord.route(dict(action="closed", pull_request=pr))[0], "MERGED")

    @patch("discord.api")
    def test_ci(self, api):
        run = self.run_data
        event = dict(workflow_run=run)
        api.return_value = {"workflow_runs": [dict(run, run_number=2)]}
        self.assertIsNone(discord.route(event))
        api.return_value["workflow_runs"][0]["conclusion"] = "failure"
        self.assertEqual(discord.route(event)[0], "RECOVERED")
        run["conclusion"] = "failure"
        self.assertEqual(discord.route(event)[0], "FAILED")
        run["conclusion"] = "cancelled"
        self.assertIsNone(discord.route(event))

    @patch("discord.api")
    def test_rejects_api_path_traversal(self, api):
        for field in ("id", "run_attempt", "workflow_id"):
            run = self.run_data.copy()
            if field != "workflow_id":
                run.update(name="GymTrack release", head_branch="main")
            run[field] = "../secrets"
            with self.assertRaises(ValueError):
                discord.route({"workflow_run": run})
        api.assert_not_called()

    @patch("discord.api")
    def test_production(self, api):
        run = dict(self.run_data, name="GymTrack release", head_branch="main")
        job = dict(name="production", conclusion="skipped", html_url="job")
        event = dict(workflow_run=run)
        api.return_value = {"jobs": [job]}
        self.assertIsNone(discord.route(event))
        run["conclusion"] = "failure"
        self.assertEqual(discord.route(event)[0], "FAILED")
        job["conclusion"] = "failure"
        self.assertEqual(discord.route(event)[0], "DEPLOY_FAILED")
        job["conclusion"] = run["conclusion"] = "success"
        api.side_effect = [{"jobs": [job]}, [dict(tag_name="prod-v1.2.3", draft=False,
                                                html_url="release")], {"sha": "abc"}]
        self.assertEqual(discord.route(event)[0], "RELEASED")
