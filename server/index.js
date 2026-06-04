import cors from "cors";
import express from "express";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { Buffer } from "node:buffer";

const app = express();
const PORT = Number(process.env.PORT || 8787);
const HOST = "127.0.0.1";
const envToken = process.env.GITHUB_TOKEN || "";
const distPath = path.resolve("dist");

app.use(cors({ origin: [/^http:\/\/127\.0\.0\.1:\d+$/, /^http:\/\/localhost:\d+$/] }));
app.use(express.json({ limit: "1mb" }));
app.use(express.static(distPath));

function run(command, args, options = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      cwd: options.cwd,
      env: { ...process.env, ...(options.env || {}) },
      shell: false
    });
    let stdout = "";
    let stderr = "";

    child.stdout.on("data", (chunk) => {
      stdout += chunk.toString();
    });
    child.stderr.on("data", (chunk) => {
      stderr += chunk.toString();
    });
    child.on("error", reject);
    child.on("close", (code) => {
      if (code === 0) {
        resolve({ stdout: stdout.trim(), stderr: stderr.trim() });
        return;
      }
      const error = new Error(stderr.trim() || stdout.trim() || `${command} exited with ${code}`);
      error.code = code;
      error.stdout = stdout.trim();
      error.stderr = stderr.trim();
      reject(error);
    });
  });
}

async function exists(target) {
  try {
    await fs.access(target);
    return true;
  } catch {
    return false;
  }
}

async function readJson(filePath) {
  const content = await fs.readFile(filePath, "utf8");
  return JSON.parse(content);
}

async function validateProjectPath(inputPath) {
  if (!inputPath || typeof inputPath !== "string") {
    throw httpError(400, "项目路径不能为空。");
  }

  const resolved = path.resolve(inputPath);
  const home = path.resolve(os.homedir());
  const stats = await fs.stat(resolved).catch(() => null);

  if (!stats || !stats.isDirectory()) {
    throw httpError(400, "项目路径不存在或不是文件夹。");
  }
  if (resolved === path.parse(resolved).root || resolved === home) {
    throw httpError(400, "项目路径过于宽泛，请选择具体项目文件夹。");
  }

  return resolved;
}

function httpError(status, message, details) {
  const error = new Error(message);
  error.status = status;
  error.details = details;
  return error;
}

function getGithubToken(req) {
  const headerToken = String(req.get("x-github-token") || "").trim();
  return headerToken || envToken;
}

function githubHeaders(tokenValue) {
  if (!tokenValue) {
    throw httpError(401, "缺少 GitHub Token，请先在页面保存 Token 或设置 GITHUB_TOKEN。");
  }
  return {
    Authorization: `Bearer ${tokenValue}`,
    Accept: "application/vnd.github+json",
    "X-GitHub-Api-Version": "2022-11-28",
    "Content-Type": "application/json"
  };
}

async function githubRequest(endpoint, tokenValue, options = {}) {
  const response = await fetch(`https://api.github.com${endpoint}`, {
    ...options,
    headers: {
      ...githubHeaders(tokenValue),
      ...(options.headers || {})
    }
  });
  const text = await response.text();
  const body = text ? JSON.parse(text) : null;

  if (!response.ok) {
    const message = body?.message || `GitHub API 请求失败：${response.status}`;
    throw httpError(response.status, message, body);
  }

  return body;
}

function sanitizeRepoName(value) {
  return String(value || "")
    .trim()
    .replace(/^\.+/, "")
    .replace(/[^\w.-]/g, "-")
    .replace(/-+/g, "-")
    .slice(0, 100);
}

async function inspectProject(projectPath) {
  const gitDir = path.join(projectPath, ".git");
  const packagePath = path.join(projectPath, "package.json");
  const indexPath = path.join(projectPath, "index.html");
  const hasGit = await exists(gitDir);
  const hasPackageJson = await exists(packagePath);
  const hasStaticEntry = await exists(indexPath);
  let packageJson = null;
  let hasBuildScript = false;
  let buildScript = "";

  if (hasPackageJson) {
    packageJson = await readJson(packagePath);
    buildScript = packageJson.scripts?.build || "";
    hasBuildScript = Boolean(buildScript);
  }

  return {
    path: projectPath,
    hasGit,
    hasPackageJson,
    hasBuildScript,
    buildScript,
    hasStaticEntry,
    deployable: hasBuildScript || hasStaticEntry,
    detectedType: hasBuildScript ? "frontend-build" : hasStaticEntry ? "static" : "unknown"
  };
}

async function ensureGitRepo(projectPath, defaultBranch, steps) {
  const hasGit = await exists(path.join(projectPath, ".git"));
  if (!hasGit) {
    await run("git", ["init", "-b", defaultBranch], { cwd: projectPath });
    steps.push({ id: "git-init", label: "初始化 Git 仓库", status: "done" });
    return;
  }

  steps.push({ id: "git-init", label: "检测到已有 Git 仓库", status: "done" });
}

async function ensureGitIdentity(projectPath) {
  const name = await run("git", ["config", "user.name"], { cwd: projectPath }).catch(() => null);
  const email = await run("git", ["config", "user.email"], { cwd: projectPath }).catch(() => null);

  if (!name?.stdout) {
    await run("git", ["config", "user.name", "GitHub Publisher"], { cwd: projectPath });
  }
  if (!email?.stdout) {
    await run("git", ["config", "user.email", "github-publisher@local"], { cwd: projectPath });
  }
}

async function commitAll(projectPath, message, steps) {
  await ensureGitIdentity(projectPath);
  await run("git", ["add", "-A"], { cwd: projectPath });
  const diff = await run("git", ["status", "--porcelain"], { cwd: projectPath });

  if (!diff.stdout) {
    steps.push({ id: "commit", label: "没有待提交变更", status: "done" });
    return;
  }

  await run("git", ["commit", "-m", message], { cwd: projectPath });
  steps.push({ id: "commit", label: "提交项目文件", status: "done" });
}

async function setRemote(projectPath, remoteUrl) {
  const remotes = await run("git", ["remote"], { cwd: projectPath });
  if (remotes.stdout.split("\n").includes("origin")) {
    await run("git", ["remote", "set-url", "origin", remoteUrl], { cwd: projectPath });
    return;
  }
  await run("git", ["remote", "add", "origin", remoteUrl], { cwd: projectPath });
}

function githubRemoteUrl(owner, repo) {
  return `https://github.com/${owner}/${repo}.git`;
}

function githubAuthArgs(tokenValue) {
  const auth = Buffer.from(`x-access-token:${tokenValue}`).toString("base64");
  return ["-c", `http.https://github.com/.extraheader=AUTHORIZATION: basic ${auth}`];
}

async function runGitHubGit(args, tokenValue, options = {}) {
  if (!tokenValue) {
    throw httpError(401, "缺少 GitHub Token，请先在页面保存 Token 或设置 GITHUB_TOKEN。");
  }
  return run("git", [...githubAuthArgs(tokenValue), ...args], options);
}

async function createRepository(tokenValue, { repoName, description, defaultBranch }) {
  const name = sanitizeRepoName(repoName);
  if (!name) {
    throw httpError(400, "仓库名不能为空。");
  }

  const user = await githubRequest("/user", tokenValue);
  const repo = await githubRequest("/user/repos", tokenValue, {
    method: "POST",
    body: JSON.stringify({
      name,
      description: description || "",
      private: false,
      auto_init: false
    })
  });

  return {
    owner: user.login,
    repo: repo.name,
    htmlUrl: repo.html_url,
    cloneUrl: repo.clone_url,
    defaultBranch
  };
}

async function configurePages(tokenValue, owner, repo) {
  const body = {
    source: {
      branch: "gh-pages",
      path: "/"
    }
  };

  try {
    return await githubRequest(`/repos/${owner}/${repo}/pages`, tokenValue, {
      method: "POST",
      body: JSON.stringify(body)
    });
  } catch (error) {
    if (error.status === 409 || error.status === 422) {
      return githubRequest(`/repos/${owner}/${repo}/pages`, tokenValue, {
        method: "PUT",
        body: JSON.stringify(body)
      });
    }
    throw error;
  }
}

async function findBuildOutput(projectPath) {
  for (const dir of ["dist", "build"]) {
    const fullPath = path.join(projectPath, dir);
    if (await exists(fullPath)) {
      return fullPath;
    }
  }
  return null;
}

async function copyPublishFiles(sourcePath, targetPath) {
  const blocked = new Set([
    ".git",
    ".github",
    "node_modules",
    ".env",
    ".DS_Store",
    "package-lock.json",
    "pnpm-lock.yaml",
    "yarn.lock"
  ]);
  const entries = await fs.readdir(sourcePath, { withFileTypes: true });

  for (const entry of entries) {
    if (blocked.has(entry.name)) continue;
    await fs.cp(path.join(sourcePath, entry.name), path.join(targetPath, entry.name), {
      recursive: true,
      force: true
    });
  }
}

async function pickFolder() {
  if (process.platform !== "darwin") {
    throw httpError(501, "当前只实现了 macOS 原生目录选择器。");
  }

  const script = 'POSIX path of (choose folder with prompt "Select a project folder")';
  const result = await run("osascript", ["-e", script]);
  const selectedPath = result.stdout.trim().replace(/\/$/, "");
  if (!selectedPath) {
    throw httpError(400, "没有选择目录。");
  }
  return selectedPath;
}

async function deployPages({ projectPath, owner, repo, tokenValue }) {
  const steps = [];
  const inspection = await inspectProject(projectPath);
  let sourcePath = projectPath;

  if (inspection.hasBuildScript) {
    await run("npm", ["install"], { cwd: projectPath });
    steps.push({ id: "install", label: "安装项目依赖", status: "done" });
    await run("npm", ["run", "build"], { cwd: projectPath });
    steps.push({ id: "build", label: "构建静态产物", status: "done" });
    sourcePath = await findBuildOutput(projectPath);
    if (!sourcePath) {
      throw httpError(400, "构建完成，但没有找到 dist 或 build 产物目录。");
    }
  } else if (!inspection.hasStaticEntry) {
    throw httpError(400, "该项目没有 build 脚本，也没有根目录 index.html，无法部署到 GitHub Pages。");
  }

  const worktreePath = path.join(os.tmpdir(), `github-publisher-${owner}-${repo}-${Date.now()}`);
  await fs.mkdir(worktreePath, { recursive: true });
  await runGitHubGit(["clone", "--branch", "gh-pages", githubRemoteUrl(owner, repo), worktreePath], tokenValue).catch(async () => {
    await runGitHubGit(["clone", githubRemoteUrl(owner, repo), worktreePath], tokenValue);
    await run("git", ["checkout", "--orphan", "gh-pages"], { cwd: worktreePath });
    await fs.rm(path.join(worktreePath, ".gitignore"), { force: true });
  });

  await ensureGitIdentity(worktreePath);
  const entries = await fs.readdir(worktreePath);
  await Promise.all(
    entries
      .filter((entry) => entry !== ".git")
      .map((entry) => fs.rm(path.join(worktreePath, entry), { recursive: true, force: true }))
  );
  await copyPublishFiles(sourcePath, worktreePath);
  await run("git", ["add", "-A"], { cwd: worktreePath });
  const status = await run("git", ["status", "--porcelain"], { cwd: worktreePath });
  if (status.stdout) {
    await run("git", ["commit", "-m", "Deploy to GitHub Pages"], { cwd: worktreePath });
    await runGitHubGit(["push", "-u", "origin", "gh-pages", "--force"], tokenValue, { cwd: worktreePath });
  }
  steps.push({ id: "pages-push", label: "发布 gh-pages 分支", status: "done" });

  await configurePages(tokenValue, owner, repo);
  steps.push({ id: "pages-config", label: "配置 GitHub Pages", status: "done" });

  return {
    steps,
    pagesUrl: `https://${owner}.github.io/${repo}/`
  };
}

app.get("/api/health", async (_req, res, next) => {
  try {
    const tokenValue = getGithubToken(_req);
    const git = await run("git", ["--version"]).then((result) => result.stdout).catch(() => "");
    res.json({
      ok: true,
      gitAvailable: Boolean(git),
      gitVersion: git,
      tokenPresent: Boolean(tokenValue),
      tokenSource: tokenValue ? (_req.get("x-github-token") ? "saved-in-browser" : "environment") : "missing"
    });
  } catch (error) {
    next(error);
  }
});

app.post("/api/token/verify", async (req, res, next) => {
  try {
    const tokenValue = getGithubToken(req);
    const user = await githubRequest("/user", tokenValue);
    res.json({
      ok: true,
      login: user.login,
      name: user.name || "",
      tokenPresent: true
    });
  } catch (error) {
    next(error);
  }
});

app.post("/api/project/pick-folder", async (_req, res, next) => {
  try {
    const projectPath = await pickFolder();
    res.json({ projectPath });
  } catch (error) {
    next(error);
  }
});

app.post("/api/project/inspect", async (req, res, next) => {
  try {
    const projectPath = await validateProjectPath(req.body.projectPath);
    res.json(await inspectProject(projectPath));
  } catch (error) {
    next(error);
  }
});

app.post("/api/github/create-and-push", async (req, res, next) => {
  const steps = [];
  try {
    const tokenValue = getGithubToken(req);
    const projectPath = await validateProjectPath(req.body.projectPath);
    const defaultBranch = req.body.defaultBranch || "main";
    const commitMessage = req.body.commitMessage || "Initial publish";
    const repo = await createRepository(tokenValue, {
      repoName: req.body.repoName,
      description: req.body.description,
      defaultBranch
    });
    steps.push({ id: "repo", label: "创建 GitHub 公开仓库", status: "done" });

    await ensureGitRepo(projectPath, defaultBranch, steps);
    await commitAll(projectPath, commitMessage, steps);
    await run("git", ["branch", "-M", defaultBranch], { cwd: projectPath });
    await setRemote(projectPath, githubRemoteUrl(repo.owner, repo.repo));
    steps.push({ id: "remote", label: "配置 origin remote", status: "done" });
    await runGitHubGit(["push", "-u", "origin", defaultBranch], tokenValue, { cwd: projectPath });
    steps.push({ id: "push", label: "推送默认分支", status: "done" });

    res.json({ ...repo, steps });
  } catch (error) {
    error.details = { ...(error.details || {}), steps };
    next(error);
  }
});

app.post("/api/deploy/pages", async (req, res, next) => {
  try {
    const tokenValue = getGithubToken(req);
    const projectPath = await validateProjectPath(req.body.projectPath);
    if (!req.body.owner || !req.body.repo) {
      throw httpError(400, "缺少 owner 或 repo。");
    }
    res.json(await deployPages({ projectPath, owner: req.body.owner, repo: req.body.repo, tokenValue }));
  } catch (error) {
    next(error);
  }
});

app.use((error, _req, res, _next) => {
  res.status(error.status || 500).json({
    error: error.message || "未知错误",
    details: error.details || null
  });
});

app.get("*", async (_req, res, next) => {
  if (_req.path.startsWith("/api")) {
    next();
    return;
  }
  const indexPath = path.join(distPath, "index.html");
  if (await exists(indexPath)) {
    res.sendFile(indexPath);
    return;
  }
  next();
});

app.listen(PORT, HOST, () => {
  console.log(`GitHub Publisher API listening on http://${HOST}:${PORT}`);
});
