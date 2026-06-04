import React, { useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import {
  AlertCircle,
  CheckCircle2,
  ExternalLink,
  FolderInput,
  Github,
  Globe2,
  KeyRound,
  Loader2,
  Play,
  RefreshCw,
  Rocket,
  Save,
  Search,
  Server,
  Settings2
} from "lucide-react";
import "./styles.css";

const defaultSteps = [
  { id: "repo", label: "创建 GitHub 仓库" },
  { id: "git-init", label: "准备 Git 仓库" },
  { id: "commit", label: "提交项目文件" },
  { id: "remote", label: "配置远程地址" },
  { id: "push", label: "推送默认分支" },
  { id: "install", label: "安装依赖" },
  { id: "build", label: "构建静态产物" },
  { id: "pages-push", label: "发布 Pages 分支" },
  { id: "pages-config", label: "配置 GitHub Pages" }
];

const tokenStorageKey = "github-publisher-token";

function App() {
  const [health, setHealth] = useState(null);
  const [inspection, setInspection] = useState(null);
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [result, setResult] = useState(null);
  const [steps, setSteps] = useState([]);
  const [dragging, setDragging] = useState(false);
  const [savedToken, setSavedToken] = useState(() => localStorage.getItem(tokenStorageKey) || "");
  const [tokenInput, setTokenInput] = useState(() => localStorage.getItem(tokenStorageKey) || "");
  const [tokenStatus, setTokenStatus] = useState({ state: "", message: "", login: "" });
  const [form, setForm] = useState({
    projectPath: "",
    repoName: "",
    description: "",
    defaultBranch: "main",
    commitMessage: "Initial publish",
    deployPages: true
  });
  const effectiveToken = tokenInput.trim() || savedToken;

  useEffect(() => {
    loadHealth();
  }, [savedToken]);

  async function request(requestPath, options = {}) {
    const headers = {
      "Content-Type": "application/json",
      ...(effectiveToken ? { "x-github-token": effectiveToken } : {}),
      ...(options.headers || {})
    };
    const response = await fetch(requestPath, {
      ...options,
      headers
    });
    const payload = await response.json().catch(() => ({}));
    if (!response.ok) {
      const details = payload.details?.message || payload.details?.error || "";
      throw new Error([payload.error || "请求失败", details].filter(Boolean).join("："));
    }
    return payload;
  }

  async function loadHealth() {
    setError("");
    const payload = await request("/api/health").catch((err) => {
      setError(err.message);
      return null;
    });
    setHealth(payload);
  }

  async function verifyToken() {
    if (!effectiveToken) {
      setTokenStatus({ state: "", message: "", login: "" });
      return;
    }
    setBusy("token");
    setError("");
    try {
      const payload = await request("/api/token/verify", { method: "POST" });
      setTokenStatus({
        state: "ok",
        message: payload.name ? `${payload.login} · ${payload.name}` : payload.login,
        login: payload.login
      });
    } catch (err) {
      setTokenStatus({ state: "error", message: err.message, login: "" });
      setError(err.message);
    } finally {
      setBusy("");
    }
  }

  async function saveToken() {
    const normalized = tokenInput.trim();
    if (normalized) {
      localStorage.setItem(tokenStorageKey, normalized);
    } else {
      localStorage.removeItem(tokenStorageKey);
    }
    setSavedToken(normalized);
    setTokenStatus(
      normalized
        ? { state: "pending", message: "已保存，正在校验 Token", login: "" }
        : { state: "", message: "", login: "" }
    );
    if (normalized) {
      await verifyTokenWith(normalized);
    } else {
      setError("");
      await loadHealth();
    }
  }

  async function verifyTokenWith(tokenValue) {
    setBusy("token");
    setError("");
    try {
      const response = await fetch("/api/token/verify", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-github-token": tokenValue
        }
      });
      const payload = await response.json().catch(() => ({}));
      if (!response.ok) {
        throw new Error(payload.error || "Token 校验失败");
      }
      setHealth((current) => ({
        ...current,
        tokenPresent: true,
        tokenSource: "saved-in-browser"
      }));
      setTokenStatus({
        state: "ok",
        message: payload.name ? `${payload.login} · ${payload.name}` : payload.login,
        login: payload.login
      });
    } catch (err) {
      setTokenStatus({ state: "error", message: err.message, login: "" });
      setError(err.message);
    } finally {
      setBusy("");
      await loadHealth();
    }
  }

  async function inspect(projectPathOverride) {
    const targetPath = (projectPathOverride || form.projectPath).trim();
    setBusy("inspect");
    setError("");
    setInspection(null);
    setResult(null);
    try {
      const payload = await request("/api/project/inspect", {
        method: "POST",
        body: JSON.stringify({ projectPath: targetPath })
      });
      setInspection(payload);
      setForm((current) => ({
        ...current,
        projectPath: payload.path,
        repoName: current.repoName || payload.path.split("/").filter(Boolean).at(-1) || ""
      }));
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy("");
    }
  }

  async function publish() {
    setBusy("publish");
    setError("");
    setResult(null);
    setSteps([]);
    try {
      const repo = await request("/api/github/create-and-push", {
        method: "POST",
        body: JSON.stringify(form)
      });
      setSteps(repo.steps || []);

      let pages = null;
      if (form.deployPages) {
        pages = await request("/api/deploy/pages", {
          method: "POST",
          body: JSON.stringify({
            projectPath: form.projectPath,
            owner: repo.owner,
            repo: repo.repo
          })
        });
        setSteps([...(repo.steps || []), ...(pages.steps || [])]);
      }

      setResult({ repo, pages });
      await loadHealth();
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy("");
    }
  }

  function updateProjectPath(projectPath) {
    setForm((current) => ({ ...current, projectPath }));
  }

  async function handleDrop(event) {
    event.preventDefault();
    setDragging(false);
    const pathFromDrop = await extractPathFromDrop(event);
    if (!pathFromDrop) {
      setError("当前浏览器没有暴露本地文件夹路径。可以点击下方按钮选择目录，或手动粘贴路径。");
      return;
    }
    updateProjectPath(pathFromDrop);
    await inspect(pathFromDrop);
  }

  function handleDragOver(event) {
    event.preventDefault();
    setDragging(true);
  }

  function handleDragLeave(event) {
    event.preventDefault();
    if (!event.currentTarget.contains(event.relatedTarget)) {
      setDragging(false);
    }
  }

  async function pickFolder() {
    setBusy("pick-folder");
    setError("");
    try {
      const payload = await request("/api/project/pick-folder", { method: "POST" });
      updateProjectPath(payload.projectPath);
      await inspect(payload.projectPath);
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy("");
    }
  }

  const stepMap = new Map();
  for (const step of steps) stepMap.set(step.id, step);

  const canPublish =
    form.projectPath && form.repoName && health?.gitAvailable && effectiveToken && !busy;
  const publishHint = !effectiveToken
    ? "先填 GitHub Token。直接填写后就可以发布，点保存会把它记在当前浏览器里。"
    : !health?.gitAvailable
      ? "本机没有检测到 Git。"
      : "";

  return (
    <main className="app-shell">
      <section className="topbar">
        <div>
          <div className="kicker">
            <Rocket size={16} />
            Local publisher
          </div>
          <h1>GitHub 发布控制台</h1>
        </div>
        <button className="icon-button" onClick={loadHealth} title="刷新服务状态">
          <RefreshCw size={18} />
        </button>
      </section>

      <section className="workspace">
        <div className="panel form-panel">
          <div className="panel-title">
            <Settings2 size={18} />
            <h2>发布设置</h2>
          </div>

          <TokenPanel
            busy={busy}
            health={health}
            effectiveToken={effectiveToken}
            savedToken={savedToken}
            tokenInput={tokenInput}
            tokenStatus={tokenStatus}
            onChange={setTokenInput}
            onSave={saveToken}
            onVerify={verifyToken}
          />

          <label>
            项目路径
            <div
              className={dragging ? "dropzone active" : "dropzone"}
              onDrop={handleDrop}
              onDragOver={handleDragOver}
              onDragLeave={handleDragLeave}
            >
              <FolderInput size={20} />
              <div>
                <strong>拖拽项目文件夹到这里</strong>
                <span>支持直接拖文件夹，或用目录选择器兜底。</span>
              </div>
            </div>
            <div className="inline-control">
              <input
                value={form.projectPath}
                onChange={(event) => updateProjectPath(event.target.value)}
                placeholder="/Users/you/project"
              />
              <button onClick={() => inspect()} disabled={!form.projectPath || busy === "inspect"} title="检测项目">
                {busy === "inspect" ? <Loader2 className="spin" size={17} /> : <Search size={17} />}
                检测
              </button>
            </div>
            <div className="path-actions">
              <button onClick={pickFolder} disabled={busy === "pick-folder"}>
                {busy === "pick-folder" ? <Loader2 className="spin" size={17} /> : <FolderInput size={17} />}
                选择目录
              </button>
              <span className="muted">拖拽不生效时，直接调用本机目录选择器。</span>
            </div>
          </label>

          <label>
            仓库名
            <input
              value={form.repoName}
              onChange={(event) => setForm({ ...form, repoName: event.target.value })}
              placeholder="my-awesome-site"
            />
          </label>

          <label>
            描述
            <input
              value={form.description}
              onChange={(event) => setForm({ ...form, description: event.target.value })}
              placeholder="可选"
            />
          </label>

          <div className="two-col">
            <label>
              默认分支
              <input
                value={form.defaultBranch}
                onChange={(event) => setForm({ ...form, defaultBranch: event.target.value })}
              />
            </label>
            <label>
              提交信息
              <input
                value={form.commitMessage}
                onChange={(event) => setForm({ ...form, commitMessage: event.target.value })}
              />
            </label>
          </div>

          <label className="toggle-row">
            <input
              type="checkbox"
              checked={form.deployPages}
              onChange={(event) => setForm({ ...form, deployPages: event.target.checked })}
            />
            <span>推送后部署 GitHub Pages</span>
          </label>

          <button className="primary-action" onClick={publish} disabled={!canPublish}>
            {busy === "publish" ? <Loader2 className="spin" size={18} /> : <Play size={18} />}
            创建公开仓库并发布
          </button>
          {publishHint ? <p className="helper-note">{publishHint}</p> : null}
        </div>

        <div className="side-stack">
          <StatusPanel health={health} />
          <InspectPanel inspection={inspection} />
          <ProgressPanel stepMap={stepMap} busy={busy} />
        </div>
      </section>

      {error ? (
        <section className="message error">
          <AlertCircle size={18} />
          <span>{error}</span>
        </section>
      ) : null}

      {result ? <ResultPanel result={result} /> : null}
    </main>
  );
}

function TokenPanel({
  busy,
  health,
  effectiveToken,
  savedToken,
  tokenInput,
  tokenStatus,
  onChange,
  onSave,
  onVerify
}) {
  const isSaving = busy === "token";
  const hasUnsavedToken = Boolean(tokenInput.trim() && tokenInput.trim() !== savedToken.trim());
  return (
    <div className="token-panel">
      <div className="panel-title compact">
        <KeyRound size={18} />
        <h2>GitHub Token</h2>
      </div>
      <div className="inline-control token-row">
        <input
          type="password"
          value={tokenInput}
          onChange={(event) => onChange(event.target.value)}
          placeholder="ghp_xxx 或 fine-grained token"
        />
        <button onClick={onSave} disabled={isSaving}>
          {isSaving ? <Loader2 className="spin" size={17} /> : <Save size={17} />}
          保存
        </button>
      </div>
      <div className="token-actions">
        <button onClick={onVerify} disabled={isSaving || !effectiveToken}>
          <Github size={16} />
          校验
        </button>
        <span className={tokenStatus.state === "ok" ? "token-note ok" : "token-note"}>
          {tokenStatus.message ||
            (hasUnsavedToken
              ? "当前输入的 Token 可以直接用于发布，点保存会记住它。"
              : health?.tokenSource === "environment"
                ? "当前正在使用环境变量里的 Token。"
                : "Token 会保存在当前浏览器的本地存储中。")}
        </span>
      </div>
    </div>
  );
}

function StatusPanel({ health }) {
  return (
    <div className="panel">
      <div className="panel-title">
        <Server size={18} />
        <h2>本地状态</h2>
      </div>
      <div className="status-grid">
        <StatusItem ok={health?.gitAvailable} label="Git" value={health?.gitVersion || "未检测"} />
      </div>
    </div>
  );
}

function StatusItem({ ok, label, value }) {
  return (
    <div className="status-item">
      {ok ? <CheckCircle2 size={17} /> : <AlertCircle size={17} />}
      <div>
        <strong>{label}</strong>
        <span>{value}</span>
      </div>
    </div>
  );
}

function InspectPanel({ inspection }) {
  return (
    <div className="panel">
      <div className="panel-title">
        <Github size={18} />
        <h2>项目检测</h2>
      </div>
      {inspection ? (
        <div className="chips">
          <Chip ok={inspection.hasGit} label="Git 仓库" />
          <Chip ok={inspection.hasPackageJson} label="package.json" />
          <Chip ok={inspection.hasBuildScript} label="build 脚本" />
          <Chip ok={inspection.hasStaticEntry} label="index.html" />
          <Chip ok={inspection.deployable} label="可部署" />
        </div>
      ) : (
        <p className="muted">拖拽或选择目录后检测。</p>
      )}
    </div>
  );
}

function Chip({ ok, label }) {
  return <span className={ok ? "chip good" : "chip"}>{label}</span>;
}

function ProgressPanel({ stepMap, busy }) {
  return (
    <div className="panel">
      <div className="panel-title">
        <Globe2 size={18} />
        <h2>执行进度</h2>
      </div>
      <div className="steps">
        {defaultSteps.map((step) => {
          const done = stepMap.has(step.id);
          return (
            <div className={done ? "step done" : "step"} key={step.id}>
              {done ? (
                <CheckCircle2 size={16} />
              ) : busy === "publish" ? (
                <span className="dot" />
              ) : (
                <span className="empty-dot" />
              )}
              <span>{stepMap.get(step.id)?.label || step.label}</span>
            </div>
          );
        })}
      </div>
    </div>
  );
}

function ResultPanel({ result }) {
  return (
    <section className="message success">
      <CheckCircle2 size={18} />
      <div>
        <strong>发布完成</strong>
        <div className="links">
          <a href={result.repo.htmlUrl} target="_blank" rel="noreferrer">
            GitHub 仓库 <ExternalLink size={14} />
          </a>
          {result.pages?.pagesUrl ? (
            <a href={result.pages.pagesUrl} target="_blank" rel="noreferrer">
              Pages 站点 <ExternalLink size={14} />
            </a>
          ) : null}
        </div>
      </div>
    </section>
  );
}

async function extractPathFromDrop(event) {
  const items = Array.from(event.dataTransfer?.items || []);
  for (const item of items) {
    const entry = item.webkitGetAsEntry?.();
    if (entry?.isDirectory && entry.fullPath) {
      const file = item.getAsFile?.();
      if (file?.path) {
        return file.path.replace(/\/[^/]+$/, "");
      }
    }
    const file = item.getAsFile?.();
    if (file?.path) {
      return file.path.replace(/\/[^/]+$/, "");
    }
  }

  const files = Array.from(event.dataTransfer?.files || []);
  const file = files[0];
  if (file?.path) {
    return file.path.replace(/\/[^/]+$/, "");
  }
  return "";
}

createRoot(document.getElementById("root")).render(<App />);
