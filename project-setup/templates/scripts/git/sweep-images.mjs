// Finds this repository's leftover Docker images for sweep.mjs, on a Docker running on this machine.
//
// Only images that provably come from here: ones tagged with a commit of this repository
// (`app:<sha>`), except the newest of each name, and untagged ones that such a build or the root
// Compose file left behind. An image used by any container, running or stopped, stays.
// Containers, volumes and build cache are never touched: build cache does not say whose it is.

import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { basename, join, sep } from "node:path";

const TIMEOUT = 60_000;
const COMPOSE_FILES = ["compose.yaml", "compose.yml", "docker-compose.yaml", "docker-compose.yml"];
const PROJECT = "com.docker.compose.project";
const REVISION = "org.opencontainers.image.revision";

/** Output of a docker command, or null when Docker is missing, stopped, stuck or refuses. */
function docker(env, ...rest) {
  const options = { encoding: "utf8", env, maxBuffer: 64 * 1024 * 1024, timeout: TIMEOUT };
  const result = spawnSync("docker", rest, options);
  return result.status === 0 ? result.stdout : null;
}

/** Details of everything the given list commands name, or null when Docker cannot say. */
function inspectAll(env, kind, ...lists) {
  const outputs = lists.map((list) => docker(env, kind, "ls", "--quiet", "--no-trunc", ...list));
  if (outputs.includes(null)) {
    return null;
  }
  const ids = [...new Set(outputs.join("\n").split("\n").filter(Boolean))];
  const details = ids.length === 0 ? "[]" : docker(env, kind, "inspect", ...ids);
  return details === null ? null : JSON.parse(details);
}

/** Whether a tag or label is the hash of a commit in this repository, and not a branch name. */
function isCommit(git, hash) {
  if (!/^[0-9a-f]{7,40}$/.test(hash ?? "")) {
    return false;
  }
  return git("rev-list", "--max-count=1", hash, "--")?.startsWith(hash) ?? false;
}

/** The project name Compose gives this repository's root, or null when it cannot be read. */
function projectName(root) {
  const file = COMPOSE_FILES.map((name) => join(root, name)).find((path) => existsSync(path));
  if (!file) {
    return null;
  }
  const named = /^name:(.*)$/m.exec(readFileSync(file, "utf8"));
  if (named) {
    return /^\s*(["']?)([a-z0-9][a-z0-9_-]*)\1\s*(?:#.*)?$/.exec(named[1])?.[2] ?? null;
  }
  const folder = basename(root).toLowerCase();
  return folder.replace(/[^a-z0-9_-]/g, "").replace(/^[_-]+/, "") || null;
}

/** That name, or null when a container shows another folder using it too. */
function composeProject(roots, containers) {
  const project = projectName(roots[0]);
  const usedElsewhere = containers.some(({ Config }) => {
    const folder = Config.Labels?.[`${PROJECT}.working_dir`] ?? "";
    const isHere = roots.some((root) => folder === root || folder.startsWith(root + sep));
    return Config.Labels?.[PROJECT] === project && !isHere;
  });
  return usedElsewhere ? null : project;
}

/** When an image was built or last tagged; an unreadable date counts as just now. */
function imageTime({ Created, Metadata }) {
  const time = Math.max(Date.parse(Created), Date.parse(Metadata?.LastTagTime ?? Created));
  return Number.isNaN(time) ? Date.now() : time;
}

/** `name:tag` split at the last colon: a registry can have a port. */
function splitTag(reference) {
  const colon = reference.lastIndexOf(":");
  return { name: reference.slice(0, colon), tag: reference.slice(colon + 1) };
}

function newestByName(images) {
  const newest = new Map();
  for (const image of images) {
    for (const { name } of (image.RepoTags ?? []).map(splitTag)) {
      newest.set(name, Math.max(newest.get(name) ?? 0, imageTime(image)));
    }
  }
  return newest;
}

/** An image pulled by digest has no tag either, but it was not built here. */
function isPulled({ RepoDigests }) {
  return (RepoDigests ?? []).some((digest) => !digest.startsWith("<none>"));
}

/** Images of the repository that nothing uses: `{ reference, megabytes, time }`. */
export function leftoverImages({ roots, git, environment }) {
  // Another machine's images are not this checkout's to delete.
  const host = docker(environment, "context", "inspect", "--format", "{{.Endpoints.docker.Host}}");
  if (!host?.startsWith("unix:")) {
    return [];
  }
  const images = inspectAll(environment, "image", [], ["--filter", "dangling=true"]);
  const containers = images && inspectAll(environment, "container", ["--all"]);
  if (!containers) {
    return [];
  }
  const used = new Set(containers.map(({ Image }) => Image));
  const newest = newestByName(images);
  const project = composeProject(roots, containers);
  const isBuiltHere = ({ Config }) =>
    isCommit(git, Config?.Labels?.[REVISION]) ||
    (project !== null && Config?.Labels?.[PROJECT] === project);

  const references = (image) => {
    if (!image.RepoTags?.length) {
      return !isPulled(image) && isBuiltHere(image) ? [image.Id] : [];
    }
    return image.RepoTags.filter((reference) => {
      const { name, tag } = splitTag(reference);
      return imageTime(image) < newest.get(name) && isCommit(git, tag);
    });
  };
  return images
    .filter(({ Id }) => !used.has(Id))
    .flatMap((image) =>
      references(image).map((reference) => ({
        reference,
        megabytes: Math.round(image.Size / 1024 / 1024),
        time: imageTime(image),
      })),
    );
}

/** Without --force, Docker refuses when a container has started using the image meanwhile. */
export function removeImage(reference, environment) {
  return docker(environment, "image", "rm", reference) !== null;
}
