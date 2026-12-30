"""What the workflow files must keep, so that every change is tested and only tested commits are released.

The files are read as text: the workflow that runs these tests has no YAML parser.
"""
import pathlib
import re
import unittest

import postgres_gate as gate

ROOT = pathlib.Path(__file__).resolve().parents[2]
WORKFLOWS = {p.name: p.read_text(encoding="utf-8")
             for p in sorted((ROOT / ".github/workflows").glob("*.y*ml"))}
# A check is known by its job id: the release scripts read the file, branch rules read the job.
RELEASE_GATES = ["quality", "backend", "postgres", "browser", "dependency-security"]
PUSH_BRANCHES = ["branches: [main, staging, 'gate/**']"]
WEEKLY_CONDITION = "if: ${{ github.event_name != 'schedule' || !vars.CI_RUNS_ON }}"


def code(text):
    """The lines without comments and empty lines."""
    lines = (re.sub(r"(^|\s)#.*$", "", line).rstrip() for line in text.splitlines())
    return [line for line in lines if line]


def block(lines, key, indent=0):
    """The lines below `key:` at this indentation, up to the next line that is not deeper."""
    head = " " * indent + key + ":"
    if head not in lines:
        return []
    out = []
    for line in lines[lines.index(head) + 1:]:
        if len(line) - len(line.lstrip()) <= indent:
            break
        out.append(line)
    return out


def jobs(name):
    """Job id to the lines of the job."""
    body = block(code(WORKFLOWS[name]), "jobs")
    ids = [m.group(1) for line in body if (m := re.fullmatch(r"  ([\w-]+):", line))]
    return {job: block(body, job, 2) for job in ids}


def job_keys(lines):
    """Key to the rest of its line, for the keys of the job itself (not of its steps)."""
    return {m.group(1): m.group(2).strip() for line in lines if (m := re.match(r"    ([\w-]+):(.*)$", line))}


def events(name):
    return [m.group(1) for line in block(code(WORKFLOWS[name]), "on") if (m := re.match(r"  (\w+):", line))]


class Workflows(unittest.TestCase):
    def test_every_outside_action_is_fixed_to_a_commit(self):
        seen = 0
        for name, text in WORKFLOWS.items():
            for line in text.splitlines():
                m = re.match(r"\s*(?:-\s+)?uses:\s*(\S+)(.*)$", line)
                if not m or m.group(1).startswith("./"):
                    continue
                seen += 1
                with self.subTest(file=name, uses=m.group(1)):
                    self.assertRegex(m.group(1), r"^[\w.-]+/[\w./-]+@[0-9a-f]{40}$")
                    self.assertRegex(m.group(2), r"^\s+# v\d+\.\d+\.\d+$")
        self.assertGreater(seen, 0)

    def test_no_workflow_asks_for_a_write_right(self):
        for name, text in WORKFLOWS.items():
            with self.subTest(file=name):
                self.assertEqual([line for line in code(text) if re.search(r":\s*write\b|write-all", line)], [])

    def test_react_doctor_runs_one_fixed_version(self):
        lines = code(WORKFLOWS["react-doctor.yml"])
        self.assertEqual(len([line for line in lines if re.fullmatch(r'\s+version: "\d+\.\d+\.\d+"', line)]), 1)

    def test_each_gate_reports_one_stable_name(self):
        for check in RELEASE_GATES:
            with self.subTest(gate=check):
                found = jobs(check + ".yml")
                self.assertEqual(list(found), [check])
                self.assertEqual(set(job_keys(found[check])) & {"name", "needs", "strategy", "continue-on-error"}, set())
        for name in WORKFLOWS:
            if not set(events(name)) & {"push", "pull_request", "pull_request_target"}:
                continue
            for check in RELEASE_GATES:
                if name != check + ".yml":
                    with self.subTest(file=name, job=check):
                        self.assertNotIn(check, jobs(name))

    def test_gates_are_never_skipped(self):
        # A skipped job counts as a success for a branch rule.
        for check in RELEASE_GATES:
            with self.subTest(gate=check):
                lines = [line.strip() for line in jobs(check + ".yml").get(check, []) if re.match(r"    if:", line)]
                self.assertEqual(lines, [WEEKLY_CONDITION] if check == "dependency-security" else [])

    def test_gates_run_for_every_change(self):
        for check in RELEASE_GATES:
            with self.subTest(gate=check):
                on = block(code(WORKFLOWS[check + ".yml"]), "on")
                self.assertEqual([line.strip() for line in block(on, "push", 2)], PUSH_BRANCHES)
                # No filter at all: a change without a result cannot be merged.
                self.assertIn("  pull_request:", on)
                self.assertEqual(block(on, "pull_request", 2), [])

    def test_android_build_waits_for_the_release_gates(self):
        script = (ROOT / "scripts/lib/require-green-ci.sh").read_text(encoding="utf-8")
        required = re.search(r'^REQUIRED_CI_WORKFLOWS="([^"]*)"$', script, re.M).group(1).split()
        found = jobs("android-release.yml")
        calls = {job: job_keys(lines)["uses"].removeprefix("./.github/workflows/")
                 for job, lines in found.items() if "uses" in job_keys(lines)}
        self.assertEqual(sorted(calls.values()), sorted(required))
        build = job_keys(found["build"])
        needs = [job.strip() for job in build["needs"].strip("[]").split(",")]
        self.assertEqual(sorted(needs), sorted(calls))
        # A condition on the build would let it run after a failed gate.
        self.assertNotIn("if", build)

    def test_fixture_ports_are_reserved(self):
        ranges = []
        for path in [".github/workflows/postgres.yml", "scripts/ci/runner-provision.sh"]:
            found = re.findall(r"\b(26\d{3})-(26\d{3})\b", (ROOT / path).read_text(encoding="utf-8"))
            self.assertTrue(found, path)
            ranges += found
        self.assertEqual(len(set(ranges)), 1, sorted(set(ranges)))
        low, high = (int(port) for port in ranges[0])
        outside = sorted(port for _, _, port, _ in gate.GATES if not low <= port <= high)
        self.assertEqual(outside, [], f"not inside {low}-{high}")
        self.assertLess(high, gate.EPHEMERAL_PORT_MIN)


if __name__ == "__main__":
    unittest.main()
