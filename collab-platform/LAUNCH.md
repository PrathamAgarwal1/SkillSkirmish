# Launching and running SkillSkirmish

Nothing here has been launched yet. This is the list to go through when it is, and what to do when something breaks.

## Before the launch

**Checked by machines** on every pull request, see `.github/workflows/`:
- [ ] Server tests, client tests, and the sandbox of each language
- [ ] Launch check: starts the whole installation, uses it, restores a backup, and stops a server while requests come in

**Settings**
- [ ] Two addresses for the machine: one for the website, one for the API
- [ ] New secrets, made with `openssl rand -hex 32`, and a copy of `SECRETS_KEY` somewhere safe. Without it, a backup can't bring back people's project variables.
- [ ] AI and sign-in keys that were ever in the repository's history are replaced
- [ ] `docker compose logs | grep "\[config\]"` shows no warnings

**On the machine itself**
- [ ] `npm run smoke -- https://api.example.com --client https://example.com`
- [ ] Two people in one file, a voice call between two networks, one battle, one published app
- [ ] `npm run loadtest -- https://api.example.com`, and write the numbers down to compare with later
- [ ] A backup every night, and one restored into an empty database by hand
- [ ] An alert that really reached somebody (stop `live` for two minutes)

**For people**
- [ ] A privacy page: what is stored, which AI services get code, how to have an account deleted
- [ ] An address for reports of abuse, because anyone can publish an app
- [ ] At least one admin (`npm run admin -- grant <username>` in `server/`, with `MONGO_URI` set), who looks at the reports on `/admin`
- [ ] The WebContainer licence, if the product earns money

## A new version

```bash
npm run backup                          # when the version changes how data is stored
git pull
docker compose build
docker compose up -d --no-deps api      # first the servers nobody notices
docker compose up -d --no-deps live     # open files are saved, browsers reconnect
docker compose up -d caddy              # last the website: it may need the new API
npm run smoke -- https://api.example.com --client https://example.com
```

For a few minutes, the old website talks to the new API. So never remove or rename something in the API in the same version that stops using it.

**Going back:** `git checkout <the version before>` and the same commands. This works as long as the old version can still read the data. If it can't, restore the backup into a new database.

## Backups

```bash
# Every night at 3, for example with cron on the machine. Then copy the file somewhere else!
docker compose exec -T api node scripts/backup.js backup /data/backup.jsonl.gz
docker compose cp api:/data/backup.jsonl.gz "backups/$(date +%F).jsonl.gz"
```

To restore: start an empty database, run `node scripts/backup.js restore <file>` with `MONGO_URI` pointing to it, look around, and only then point the servers at it. It refuses to write into a database that isn't empty.

At worst, a day of work is lost. If that is too much, use a MongoDB with continuous backups (Atlas, paid).

## When something breaks

| People say | Look at | Then |
|---|---|---|
| "The site doesn't open" | `docker compose ps`, `docker compose logs caddy` | Often DNS or a certificate. Is the disk full? `df -h` |
| "It says Server Error" | Ask for the id in the answer (`requestId`), then `docker compose logs api live \| grep <id>` | |
| "Everything is slow" | Prometheus: `histogram_quantile(0.95, sum by (le, route) (rate(http_request_duration_seconds_bucket[5m])))` | One route: probably a slow query. All, with a busy event loop: `docker compose up -d --scale api=4 --no-recreate` |
| "I don't see what the others type" | `docker compose logs --tail 100 live` | `docker compose restart live`, unless `ss_oldest_unsaved_seconds` is high |
| "My last changes are gone" | The file's history in the IDE (🕘), the last 50 saves | |
| `ss_oldest_unsaved_seconds` is high | MongoDB: `docker compose logs mongo`, disk space | **Don't restart live.** The edits are only in its memory. They are saved when the database is back. |
| Somebody publishes something bad | The project's owner is in the database: `deployments` → `project` → `room` → `owner` | On the website, `/admin` → Apps: paste the address and take it down. Block the account too when it was on purpose: that signs it out everywhere and takes its other apps offline. Pictures and scripts can stay in a visitor's browser for 5 more minutes. A blocked person can still sign up again with another email address |
| A secret got out | | Replace it. `JWT_SECRET`: everyone signs in again. `SECRETS_KEY`: everyone enters their project variables again. |

## Costs, roughly

Estimates, not measured. Check them with the load test on the real machine.

| Setup | Fits | Per month |
|---|---|---|
| Free (Vercel, Render, Atlas) | A demo. It sleeps after 15 quiet minutes. | $0 |
| `deploy/` on one machine, 2 CPUs and 4 GB | Hundreds of people, code runs in their browsers | $5–25 |
| With Docker sandboxes, 8 CPUs and 16 GB | About 10 projects running at once | $50–100 |
