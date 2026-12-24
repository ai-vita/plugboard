// A fixture for skill installs from GitHub (skills.md §3, testing.md §2): the commits API, which
// resolves a ref to a commit, and codeload tarballs. Point `config.github.apiUrl` at `apiUrl` and
// `config.github.codeloadUrl` at `codeloadUrl`.

import { createHash } from "node:crypto";
import { json, listen } from "./http.ts";
import { type TarEntry, tarGz } from "./tar.ts";

export interface FixtureFile extends TarEntry {
  /**
   * Write `path` into the tarball as given instead of under GitHub's top directory
   * (`<name>-<commit>/`), to build archives with absolute paths and the like.
   */
  rawPath?: boolean;
}

export interface FixtureRepo {
  /** Default `main`. `HEAD` resolves to it. */
  defaultBranch?: string;
  /** Branches and tags, each with the files of its commit. */
  refs: Record<string, FixtureFile[]>;
}

export interface GitHubRequest {
  method: string;
  path: string;
  headers: Record<string, string>;
}

export interface GitHubFixture {
  /** Origin of the server. */
  url: string;
  /** Use as `config.github.apiUrl`. */
  apiUrl: string;
  /** Use as `config.github.codeloadUrl`. */
  codeloadUrl: string;
  /** The commit a ref of a repo (`owner/name`) points at. */
  commitOf(repo: string, ref: string): string;
  /** Points a ref at a new commit with these files (adding the repo or ref if needed); returns it. */
  setRef(repo: string, ref: string, files: FixtureFile[]): string;
  /** Every request, in order, for assertions on paths and headers such as the token. */
  requests: GitHubRequest[];
  close(): Promise<void>;
}

interface Commit {
  sha: string;
  files: FixtureFile[];
}

interface RepoState {
  defaultBranch: string;
  refs: Map<string, string>; // ref → sha
  commits: Map<string, Commit>; // sha → commit
}

function commitSha(repo: string, ref: string, files: FixtureFile[]): string {
  const hash = createHash("sha1").update(`${repo}\0${ref}\0`);
  for (const f of files) {
    hash.update(`${f.path}\0${f.type ?? "file"}\0${f.target ?? ""}\0${f.rawPath ? 1 : 0}\0`);
    hash.update(typeof f.content === "string" ? f.content : (f.content ?? new Uint8Array()));
    hash.update("\0");
  }
  return hash.digest("hex");
}

export async function startGitHubFixture(options: {
  repos: Record<string, FixtureRepo>;
  /** Default a random port. A fixed one lets an app be configured before the fixture starts. */
  port?: number;
}): Promise<GitHubFixture> {
  const repos = new Map<string, RepoState>();
  const requests: GitHubRequest[] = [];

  function setRef(repo: string, ref: string, files: FixtureFile[]): string {
    let state = repos.get(repo);
    if (!state) {
      state = { defaultBranch: "main", refs: new Map(), commits: new Map() };
      repos.set(repo, state);
    }
    const sha = commitSha(repo, ref, files);
    state.commits.set(sha, { sha, files });
    state.refs.set(ref, sha);
    return sha;
  }

  for (const [repo, def] of Object.entries(options.repos)) {
    repos.set(repo, {
      defaultBranch: def.defaultBranch ?? "main",
      refs: new Map(),
      commits: new Map(),
    });
    for (const [ref, files] of Object.entries(def.refs)) setRef(repo, ref, files);
  }

  /** Resolves a branch, tag, `HEAD`, full commit or an unambiguous prefix of 7+ characters. */
  function resolve(state: RepoState, ref: string): Commit | undefined {
    const sha = state.refs.get(ref === "HEAD" ? state.defaultBranch : ref);
    if (sha) return state.commits.get(sha);
    if (/^[0-9a-f]{7,40}$/.test(ref)) {
      const matches = [...state.commits.values()].filter((c) => c.sha.startsWith(ref));
      if (matches.length === 1) return matches[0];
    }
    return undefined;
  }

  const notFound = () => json({ message: "Not Found", status: "404" }, 404);

  const listening = await listen((request) => {
    const url = new URL(request.url);
    requests.push({
      method: request.method,
      path: url.pathname + url.search,
      headers: Object.fromEntries(request.headers),
    });
    if (request.method !== "GET") return json({ message: "Not Found" }, 404);

    // /api/repos/:owner/:name/commits/:ref (the ref may contain slashes)
    const api = /^\/api\/repos\/([^/]+)\/([^/]+)\/commits\/(.+)$/.exec(url.pathname);
    if (api) {
      const [, owner, name, rawRef] = api as unknown as [string, string, string, string];
      const state = repos.get(`${owner}/${name}`);
      if (!state) return notFound();
      const ref = decodeURIComponent(rawRef);
      const commit = resolve(state, ref);
      if (!commit) return json({ message: `No commit found for SHA: ${ref}`, status: "422" }, 422);
      if (request.headers.get("accept")?.includes("application/vnd.github.sha")) {
        return new Response(commit.sha, {
          headers: { "content-type": "application/vnd.github.sha; charset=utf-8" },
        });
      }
      return json({
        sha: commit.sha,
        commit: { message: `Fixture commit for ${ref}` },
        html_url: `https://github.com/${owner}/${name}/commit/${commit.sha}`,
      });
    }

    // /codeload/:owner/:name/tar.gz/:ref
    const codeload = /^\/codeload\/([^/]+)\/([^/]+)\/tar\.gz\/(.+)$/.exec(url.pathname);
    if (codeload) {
      const [, owner, name, rawRef] = codeload as unknown as [string, string, string, string];
      const state = repos.get(`${owner}/${name}`);
      const commit = state && resolve(state, decodeURIComponent(rawRef));
      if (!commit) return new Response("404: Not Found", { status: 404 });
      const top = `${name}-${commit.sha}`;
      // Like GitHub's tarballs: the top directory, a directory entry before the first file in
      // each directory, and the commit in a pax global header.
      const entries: TarEntry[] = [{ path: `${top}/`, type: "directory" }];
      const dirs = new Set<string>();
      for (const { rawPath, ...entry } of commit.files) {
        if (rawPath) {
          entries.push(entry);
          continue;
        }
        const segments = entry.path.replace(/\/$/, "").split("/").slice(0, -1);
        for (let i = 1; i <= segments.length; i++) {
          const dir = `${top}/${segments.slice(0, i).join("/")}/`;
          if (!dirs.has(dir)) {
            dirs.add(dir);
            entries.push({ path: dir, type: "directory" });
          }
        }
        const path = `${top}/${entry.path}`;
        if (entry.type === "directory") {
          const dir = path.endsWith("/") ? path : `${path}/`;
          if (dirs.has(dir)) continue;
          dirs.add(dir);
          entries.push({ ...entry, path: dir });
        } else if (entry.type === "link" && entry.target) {
          // A hard link names another member of the archive, so it carries the top directory too.
          entries.push({ ...entry, path, target: `${top}/${entry.target}` });
        } else {
          entries.push({ ...entry, path });
        }
      }
      return new Response(tarGz(entries, commit.sha), {
        headers: {
          "content-type": "application/x-gzip",
          "content-disposition": `attachment; filename=${top}.tar.gz`,
        },
      });
    }
    return notFound();
  }, options.port);

  return {
    url: listening.url,
    apiUrl: `${listening.url}/api`,
    codeloadUrl: `${listening.url}/codeload`,
    commitOf(repo, ref) {
      const state = repos.get(repo);
      const commit = state && resolve(state, ref);
      if (!commit) throw new Error(`No commit for ${repo}@${ref}`);
      return commit.sha;
    },
    setRef,
    requests,
    close: () => listening.close(),
  };
}
