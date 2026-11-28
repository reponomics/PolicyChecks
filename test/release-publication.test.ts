import { spawnSync } from "node:child_process";
import {
  chmodSync,
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

const workflow = readFileSync(
  new URL("../.github/workflows/release-please.yml", import.meta.url),
  "utf8"
);
// Exercise the actual workflow script, without adding a YAML parser dependency.
const publicationStep = workflow.match(
  /      - name: Upload assets and publish\n        run: \|\n((?: {10}[^\n]*\n|\n)+)/
)?.[1];
if (!publicationStep) throw new Error("Publication run block not found");
const script = publicationStep.replace(/^ {10}/gm, "");
const archive = "policychecks-v1.2.3.tar.gz";
const bundle = `${archive}.sigstore.json`;
const assets = { [archive]: "verified archive bytes", [bundle]: "verified bundle bytes" };

describe("release publication retries", () => {
  let directory: string;
  let state: string;

  beforeEach(() => {
    directory = mkdtempSync(join(tmpdir(), "policychecks-release-test-"));
    state = join(directory, "remote");
    mkdirSync(join(state, "assets"), { recursive: true });
    mkdirSync(join(directory, "release-assets"));
    mkdirSync(join(directory, "bin"));
    const gh = join(directory, "bin", "gh");
    copyFileSync(new URL("./fixtures/release-gh.sh", import.meta.url), gh);
    chmodSync(gh, 0o755);
    writeFileSync(join(state, "is-draft"), "true\n");
    writeFileSync(join(state, "mutations"), "");
    for (const [name, content] of Object.entries(assets)) {
      writeFileSync(join(directory, "release-assets", name), content);
    }
  });

  afterEach(() => rmSync(directory, { recursive: true, force: true }));

  function publish(failure = "") {
    // Match the fail-fast Bash behavior of GitHub-hosted Linux run steps.
    return spawnSync("bash", ["--noprofile", "--norc", "-eo", "pipefail", "-c", script], {
      cwd: directory,
      encoding: "utf8",
      env: {
        ...process.env,
        PATH: `${join(directory, "bin")}:${process.env.PATH}`,
        TAG: "v1.2.3",
        GITHUB_REPOSITORY: "example/policychecks",
        RELEASE_TEST_STATE: state,
        RELEASE_TEST_FAILURE: failure
      }
    });
  }

  function expectPublishedAssets() {
    expect(readFileSync(join(state, "is-draft"), "utf8").trim()).toBe("false");
    for (const [name, content] of Object.entries(assets)) {
      expect(readFileSync(join(state, "assets", name), "utf8")).toBe(content);
    }
  }

  it("resumes after a partial upload", () => {
    expect(publish("upload-after-first").status).not.toBe(0);
    expect(readdirSync(join(state, "assets"))).toEqual([archive]);
    expect(readFileSync(join(state, "is-draft"), "utf8").trim()).toBe("true");

    expect(publish().status).toBe(0);
    expectPublishedAssets();
  });

  it("resumes after uploading both assets but failing to publish", () => {
    expect(publish("edit-before").status).not.toBe(0);
    expect(readdirSync(join(state, "assets")).sort()).toEqual([archive, bundle].sort());
    expect(readFileSync(join(state, "is-draft"), "utf8").trim()).toBe("true");

    expect(publish().status).toBe(0);
    expectPublishedAssets();
  });

  it("recognizes publication after a lost response without further mutation", () => {
    expect(publish("edit-after").status).not.toBe(0);
    expectPublishedAssets();
    const mutations = readFileSync(join(state, "mutations"), "utf8");

    expect(publish().status).toBe(0);
    expect(readFileSync(join(state, "mutations"), "utf8")).toBe(mutations);
    expectPublishedAssets();
  });

  it.each([archive, bundle])("rejects a published release with mismatched %s", (name) => {
    expect(publish().status).toBe(0);
    writeFileSync(join(state, "assets", name), "unexpected bytes");
    const mutations = readFileSync(join(state, "mutations"), "utf8");

    expect(publish().status).not.toBe(0);
    expect(readFileSync(join(state, "mutations"), "utf8")).toBe(mutations);
    expect(readFileSync(join(state, "assets", name), "utf8")).toBe("unexpected bytes");
  });

  it.each([archive, bundle])("rejects a published release missing %s", (name) => {
    expect(publish().status).toBe(0);
    rmSync(join(state, "assets", name));
    const mutations = readFileSync(join(state, "mutations"), "utf8");

    expect(publish().status).not.toBe(0);
    expect(readFileSync(join(state, "mutations"), "utf8")).toBe(mutations);
  });

  it("does not mutate a release when its state cannot be read", () => {
    expect(publish("view").status).not.toBe(0);
    expect(readFileSync(join(state, "mutations"), "utf8")).toBe("");
    expect(readdirSync(join(state, "assets"))).toEqual([]);
  });

  it("does not mutate a release with an unexpected draft-state response", () => {
    writeFileSync(join(state, "is-draft"), "null\n");

    expect(publish().status).not.toBe(0);
    expect(readFileSync(join(state, "mutations"), "utf8")).toBe("");
    expect(readdirSync(join(state, "assets"))).toEqual([]);
  });
});
