import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import test from "node:test";
import { parse } from "yaml";
import { releaseMetadata, tagInputs } from "../release-metadata.mjs";

const { version } = JSON.parse(
  readFileSync(new URL("../../packages/paseo-ux/package.json", import.meta.url), "utf8"),
);

test("an unapproved branch can prepare artifacts but cannot publish", () => {
  const input = { directory: "paseo-ux", version, ref: "refs/heads/change" };
  assert.match(releaseMetadata(input).artifact, /\.tgz$/);
  assert.throws(() => releaseMetadata({ ...input, publish: true }), /main branch/);
});

test("rejects a mismatched version and path traversal before release preparation", () => {
  assert.throws(
    () => releaseMetadata({ directory: "paseo-ux", version: "9.0.0" }),
    /match the package manifest/,
  );
  assert.throws(() => releaseMetadata({ directory: "../outside", version }), /Invalid package/);
});

test("every public plugin supports a matching release tag and manual preparation", () => {
  const workflow = parse(
    readFileSync(new URL("../../.github/workflows/release.yml", import.meta.url), "utf8"),
  );
  const packages = new URL("../../packages/", import.meta.url);
  for (const entry of readdirSync(packages, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const directory = entry.name;
    const pkg = JSON.parse(readFileSync(new URL(`${directory}/package.json`, packages), "utf8"));
    if (pkg.private) continue;
    assert.ok(workflow.on.workflow_dispatch.inputs.package.options.includes(directory));
    const inputs = tagInputs(`refs/tags/${directory}-v${pkg.version}`);
    const result = releaseMetadata(inputs);
    assert.equal(result.name, pkg.name);
    assert.equal(result.version, pkg.version);
  }
});

test("stable tags go to latest and prereleases to next", () => {
  assert.deepEqual(tagInputs("refs/tags/paseo-ux-v1.2.3"), {
    directory: "paseo-ux",
    version: "1.2.3",
    tag: "latest",
  });
  assert.equal(tagInputs("refs/tags/paseo-auto-retry-v0.2.0-rc.1").tag, "next");
});

test("invalid tag names or mismatched versions cannot select an artifact", () => {
  for (const ref of [
    "refs/heads/paseo-ux-v1.2.3",
    "refs/tags/paseo-../ux-v1.2.3",
    "refs/tags/paseo-ux-v1.2",
    "refs/tags/paseo-ux-vv1.2.3",
  ]) {
    assert.throws(() => tagInputs(ref), /Invalid plugin release tag/);
  }
  assert.throws(
    () => releaseMetadata(tagInputs("refs/tags/paseo-ux-v9.0.0")),
    /match the package manifest/,
  );
});
