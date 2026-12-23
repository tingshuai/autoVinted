from acceptance import ensure_db, stage

ensure_db()
stage("country-build", ["npm.cmd", "run", "build"])
stage("country-unit", ["npm.cmd", "test"])
stage("country-uk-italy", ["node.exe", "scripts/country-smoke.mjs"], "PASS UK/Italy")
stage("country-desktop-ui", ["node.exe", "scripts/ui-smoke.mjs"])
stage("country-diff-check", ["git", "diff", "--check"])
