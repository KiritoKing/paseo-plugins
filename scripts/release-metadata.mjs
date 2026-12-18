import { appendFileSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import semver from "semver";

const root = fileURLToPath(new URL("../", import.meta.url));

export function tagInputs(ref) {
  const match = /^refs\/tags\/(paseo-[a-z0-9-]+)-v([0-9].*)$/.exec(ref);
  if (!match || semver.valid(match[2]) !== match[2]) throw new Error("Invalid plugin release tag.");
  const [, directory, version] = match;
  return { directory, version, tag: semver.prerelease(version) ? "next" : "latest" };
}

export function releaseMetadata({ directory, version, tag = "latest", publish = false, ref }) {
  if (!/^paseo-[a-z0-9-]+$/.test(directory ?? "")) throw new Error("Invalid package directory.");
  const pkg = JSON.parse(
    readFileSync(resolve(root, "packages", directory, "package.json"), "utf8"),
  );
  if (pkg.private || pkg.name !== `@chlrc/${directory}`) {
    throw new Error("Expected a public plugin matching its directory.");
  }
  if (!version || semver.valid(version) !== version || pkg.version !== version) {
    throw new Error("Requested version must match the package manifest exactly.");
  }
  if (!["latest", "next"].includes(tag)) throw new Error("Release tag must be latest or next.");
  if (semver.prerelease(version) && tag === "latest") {
    throw new Error("Prereleases must use the next dist-tag.");
  }
  if (publish && ref !== "refs/heads/main")
    throw new Error("Publication requires the main branch.");
  return {
    name: pkg.name,
    version,
    tag,
    artifact: `work/packages/${pkg.name.replace("@", "").replace("/", "-")}-${version}.tgz`,
  };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const inputs =
    process.env.GITHUB_EVENT_NAME === "push"
      ? tagInputs(process.env.GITHUB_REF)
      : {
          directory: process.env.RELEASE_PACKAGE,
          version: process.env.RELEASE_VERSION,
          tag: process.env.RELEASE_TAG,
          publish: process.env.RELEASE_PUBLISH === "true",
          ref: process.env.GITHUB_REF,
        };
  const metadata = releaseMetadata(inputs);
  for (const [key, value] of Object.entries(metadata)) {
    if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `${key}=${value}\n`);
    console.log(`${key}: ${value}`);
  }
}
