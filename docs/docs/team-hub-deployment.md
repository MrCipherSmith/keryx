# Self-hosting the Team Hub

Installing and running a Hub is described in the Team Hub section. This page keeps the parts for special cases: moving an old source-build installation, and releasing the Hub.

| Subject | Page |
|---|---|
| Modes, requirements, installation, Cloudflare SSO | [Install the Team Hub](hub/install.md) |
| Status, upgrade, rollback, backup, notifications, session sync settings | [Operate the Hub](hub/operations.md) |
| Keys, agent keys, security of each mode | [Access and security](hub/access-and-security.md) |

## Folios open by link

In `cloudflare` mode, folios open to anyone with their link need one setting in Cloudflare Access: [Links behind Cloudflare Access](hub/folios.md#links-behind-cloudflare-access).

## Pairing and re-pairing machines

Who may control a machine's shared sessions: [Who may control shared sessions](hub/machines.md#who-may-control-shared-sessions). How to pair again: [Pair a machine again](hub/machines.md#pair-a-machine-again).

## Upgrade notes for the session sync release

- **Pair machines again.** Every machine paired before this release must be
  paired again before anyone can control its shared sessions from the Hub. See
  [Pair a machine again](hub/machines.md#pair-a-machine-again).
- **Only the author controls a shared session.** Before this release any
  operator could claim control. Now other operators read only.
- **Notifications follow the same rule.** A notification that asks for an
  action (an approval or a question is waiting) goes only to the author of the
  shared session. "Turn finished" and "live share lost" go to every operator who
  can open the project.
- **New settings, all optional.** The four `KERYX_HUB_SESSION_SYNC_MAX_*`
  variables in [Session sync settings](hub/operations.md#session-sync-settings). The release files already list them, commented out.
- **More in backups.** The database now also holds synced session history and
  personal-token digests. Treat backups as holding everyone's conversations.
- **Provider and model on the Hub.** A synced session records the provider and
  model it ran on. A value that does not look like a model name, or that holds
  something Keryx recognises as a credential, is stored as `[withheld]`. A
  restore treats it as no recorded model and uses the machine's default.

## Adopt a source-build installation

Compatible legacy source-build installations need adoption before the release update command can operate. The generic `migrate-legacy.py` helper ships inside the verified install bundle, defaults to rehearsal only, and requires an explicit non-secret deployment profile. It has no private hostname, project, overlay or image-repository default.

Create a profile owned by the installation owner (or root), with no group/world write permission. It accepts exactly these four fields:

```json
{
  "composeProject": "example-team-hub",
  "publicOrigin": "https://hub.example.test",
  "imageRepository": "ghcr.io/mrciphersmith/keryx-team-hub",
  "legacyOverlay": "compose.legacy.yaml"
}
```

Replace the example project, origin and overlay with the existing installation's identities; the image repository must match the verified release's digest-pinned image. Review the file before selecting it. The helper checks it against running container labels, the existing origin, source paths and the original `<composeProject>_hub-data` volume. Unknown/duplicate fields, userinfo or paths in the HTTPS origin, unpinned images, overlay paths and unsafe profile file permissions are rejected before deployment work.

```sh
python3 verified-install/migrate-legacy.py \
  --root "$HOME/example-team-hub" \
  --deployment-profile "$PWD/deployment-profile.json" \
  --artifacts "$PWD" --version "$release" --check
# Only after successful rehearsal and a maintenance window:
python3 verified-install/migrate-legacy.py \
  --root "$HOME/example-team-hub" \
  --deployment-profile "$PWD/deployment-profile.json" \
  --artifacts "$PWD" --version "$release" --apply --yes
```

The [adoption handoff](https://github.com/MrCipherSmith/keryx/blob/main/docs/handoffs/hub-legacy-adoption.md) supplies a profile template and complete download/backup procedure. Each installation fills its own profile with the same safety checks. `keryx hub update` continues to refuse legacy wrappers until adoption succeeds.

## Releasing (maintainers)

Pushing a `v*` tag runs the existing release job first (the whole suite and gates, npm publish, the GitHub Release). The Hub job then runs after it, using the same version:

- packages the source archive and the Linux x64 binaries (`scripts/package-team-hub.ts`) and builds the image **from the extracted archive**, not the checkout;
- runs the image smoke, `docker compose config` for every mode, the rendered-config checks and the install/upgrade/rollback end-to-end script before publishing;
- pushes `ghcr.io/mrciphersmith/keryx-team-hub:<version>` (and `latest`, for non-prerelease versions) for `linux/amd64` and `linux/arm64`, with BuildKit provenance and SBOM attestations, then pulls the pushed digest anonymously and starts it;
- uploads `team-hub-prototype-source.tar.gz`, the two binaries, `team-hub-install.tar.gz`, `team-hub-install.sh`, `team-hub-image.txt` (the image reference pinned by digest) and `SHA256SUMS` to the Release.

`SHA256SUMS` guards against a corrupt or mismatched download. It does not prove who published the release, because it comes from the same place as the files; the image digest it covers is what the install then pins, and the attestations are visible with `docker buildx imagetools inspect ghcr.io/mrciphersmith/keryx-team-hub:<version>`.

The first time the package is published to GitHub Container Registry it may be private. The job fails at its anonymous-pull step in that case; make the package public once in its settings and re-run the job.

CI (`team-hub-distribution` in `ci.yml`) builds the image from the packaged archive on every pull request and runs the same checks, so a change that breaks the image fails before a tag does.

The ordinary packaging tests use no registry network and no host Bun cache. The extracted-runtime integration proof is opt-in and runs in CI's `team-hub-distribution` job. To run it locally, prepare an empty private cache explicitly, then run the test offline against that cache:

```sh
bun scripts/prepare-team-hub-runtime-cache.ts --allow-network --cache /absolute/path/to/new-private-cache
KERYX_HUB_RUNTIME_CACHE=/absolute/path/to/new-private-cache bun test scripts/package-team-hub.test.ts
```

The preparation command downloads only the frozen Hub runtime dependency set. The test copies that cache into a temporary isolated installation, preserves the registry identity used during preparation, uses `bun install --offline`, and starts the actual extracted Hub/MCP runtime. The install child receives a rejecting loopback proxy with both proxy-bypass variants cleared; any attempted connection fails the zero-connection assertion. CI additionally runs the proof in a matching Bun container with `--network none --pull=never`, after explicitly pulling that image during preparation. Changing `--registry` for the proof is intentionally avoided: Bun 1.4 scopes offline metadata to that registry and otherwise rejects a complete cache prepared from the default registry. Without the cache environment variable, this network integration proof is skipped; archive closure, build boundaries and empty-cache offline refusal still run in the ordinary suite.
