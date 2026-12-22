// Keys are both workflow_dispatch input names and Tauri updater targets.
const linux = "blacksmith-4vcpu-ubuntu-2604";
const windows = "blacksmith-4vcpu-windows-2025";
const macos = "blacksmith-6vcpu-macos-latest";
const builds = {
  "linux-x86_64": {
    runner: linux,
    target: "x86_64-unknown-linux-gnu",
    bundles: "appimage",
    suffix: "_amd64.AppImage",
  },
  "linux-aarch64": {
    runner: `${linux}-arm`,
    target: "aarch64-unknown-linux-gnu",
    bundles: "appimage",
    suffix: "_aarch64.AppImage",
  },
  "linux-i686": {
    runner: "blacksmith-4vcpu-ubuntu-2204",
    target: "i686-unknown-linux-gnu",
    bundles: "appimage",
    suffix: "_i386.AppImage",
  },
  "windows-x86_64": {
    runner: windows,
    target: "x86_64-pc-windows-msvc",
    bundles: "nsis",
    suffix: "_x64-setup.exe",
  },
  "windows-i686": {
    runner: windows,
    target: "i686-pc-windows-msvc",
    bundles: "nsis",
    suffix: "_x86-setup.exe",
  },
  "darwin-x86_64": {
    runner: macos,
    target: "x86_64-apple-darwin",
    bundles: "dmg,app",
    suffix: "_x64.app.tar.gz",
  },
  "darwin-aarch64": {
    runner: macos,
    target: "aarch64-apple-darwin",
    bundles: "dmg,app",
    suffix: "_aarch64.app.tar.gz",
  },
};
const allTargets = Object.keys(builds);

function matrix({ environment, release_id, targets }) {
  const selected = !release_id
    ? allTargets.filter((key) => key.endsWith("-x86_64"))
    : environment === "production"
      ? allTargets
      : JSON.parse(targets);
  if (!selected.length || !selected.every((key) => allTargets.includes(key))) {
    throw new Error("Select at least one supported target");
  }
  return selected.map((key) => builds[key]);
}

async function createCandidate(github, context, inputs) {
  const { environment } = inputs;
  if (!["development", "staging"].includes(environment)) {
    throw new Error("Only development and staging releases can be dispatched");
  }
  const targets = allTargets.filter((key) => inputs[key] === true);
  if (!targets.length) throw new Error("Select at least one target");

  const repo = context.repo;
  const { data: pulls } = await github.rest.pulls.list({
    ...repo,
    state: "open",
    base: "master",
    head: `${repo.owner}:release-please--branches--master`,
  });
  const pr = pulls.find((pull) => pull.labels.some(({ name }) => name === "autorelease: pending"));
  if (!pr) throw new Error("No pending release-please PR targeting master");

  const { data: file } = await github.rest.repos.getContent({
    ...repo,
    ref: pr.head.sha,
    path: ".release-please-manifest.json",
  });
  const base = JSON.parse(Buffer.from(file.content, "base64").toString())["."];
  if (!/^\d+\.\d+\.\d+$/.test(base)) throw new Error(`Invalid release version: ${base}`);

  // Include drafts so a failed build never reuses an earlier candidate's tag.
  const releases = await github.paginate(github.rest.repos.listReleases, {
    ...repo,
    per_page: 100,
  });
  const prefix = `${environment}/${base}-rc.`;
  let next = 0;
  for (const { tag_name } of releases) {
    if (!tag_name.startsWith(prefix)) continue;
    const number = tag_name.slice(prefix.length);
    if (/^\d+$/.test(number)) next = Math.max(next, Number(number) + 1);
  }
  const tag_name = `${prefix}${next}`;
  const { data } = await github.rest.repos.createRelease({
    ...repo,
    tag_name,
    target_commitish: context.sha,
    name: `v${base}-rc.${next}/${environment}`,
    body: `Release candidate for #${pr.number}: ${targets.join(", ")}.`,
    draft: true,
    prerelease: true,
  });
  return { id: data.id, tag_name, targets };
}

// Build latest.json once, not concurrently in every tauri-action job. Draft
// assets have API URLs subject to GitHub's per-IP rate limit (exam-env#156).
async function updaterManifest(github, repo, release, targets) {
  const [environment, version] = release.tag_name.split("/");
  const selected = environment === "production" ? allTargets : targets;
  if (!selected.length) throw new Error("No updater targets");
  const tag = release.tag_name.split("/").map(encodeURIComponent).join("/");
  const url = `https://github.com/${repo.owner}/${repo.repo}/releases/download/${tag}`;
  const platforms = {};
  for (const key of selected) {
    const { suffix, bundles } = builds[key];
    const asset = release.assets.find(({ name }) => name.endsWith(`_${version}${suffix}`));
    const sig = release.assets.find(({ name }) => name === `${asset?.name}.sig`);
    if (!asset?.size || !sig?.size) throw new Error(`Missing updater or signature for ${key}`);
    // The macOS archive is for updates; first-time installations need the DMG too.
    if (key.startsWith("darwin-")) {
      const dmg = asset.name.replace(/\.app\.tar\.gz$/, ".dmg");
      if (!release.assets.some(({ name, size }) => name === dmg && size > 0)) {
        throw new Error(`Missing installer for ${key}`);
      }
    }
    const { data } = await github.rest.repos.getReleaseAsset({
      ...repo,
      asset_id: sig.id,
      headers: { accept: "application/octet-stream" },
    });
    const signature = Buffer.from(data).toString().trim();
    if (!signature) throw new Error(`Empty signature for ${key}`);
    const entry = { signature, url: `${url}/${encodeURIComponent(asset.name)}` };
    platforms[key] = entry;
    const bundle = bundles === "dmg,app" ? "app" : bundles;
    platforms[`${key}-${bundle}`] = entry;
  }
  return { version, notes: release.body, pub_date: release.created_at, platforms };
}

async function publish(github, repo, { release_id, tag_name, targets }) {
  if (!Number.isSafeInteger(release_id) || release_id <= 0) throw new Error("Invalid release ID");
  const releases = github.rest.repos;
  const { data: release } = await releases.getRelease({ ...repo, release_id });
  const environment = release.tag_name.split("/")[0];
  if (
    !/^(production|staging|development)\//.test(release.tag_name) ||
    (tag_name && release.tag_name !== tag_name)
  ) {
    throw new Error(`Unexpected release tag: ${release.tag_name}`);
  }
  const name = "latest.json";
  const existing = release.assets.find((asset) => asset.name === name);
  // Allow a failed R2 sync to be retried without modifying a published release.
  if (!release.draft) {
    if (!existing) throw new Error("Published release has no latest.json");
    return environment;
  }
  if (!tag_name) throw new Error("Manual sync requires a published release");

  const manifest = await updaterManifest(github, repo, release, targets);
  const data = Buffer.from(JSON.stringify(manifest, null, 2));
  if (existing) await releases.deleteReleaseAsset({ ...repo, asset_id: existing.id });
  await releases.uploadReleaseAsset({
    ...repo,
    release_id,
    name,
    data,
    headers: { "content-type": "application/json", "content-length": data.length },
  });
  await releases.updateRelease({ ...repo, release_id, draft: false });
  return environment;
}

module.exports = { matrix, createCandidate, publish };
