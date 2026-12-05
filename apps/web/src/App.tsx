import { Suspense, lazy, useCallback, useEffect, useRef, useState } from "react";
import type {
  ModelAdapterInfo,
  SandboxStatus,
  SkillCatalogRecord,
  SkillPackage,
} from "@skillforge/core";
import {
  Anvil,
  Code2,
  FlaskConical,
  FolderInput,
  GitBranch,
  Moon,
  ShieldCheck,
  ShieldOff,
  Store,
  Sun,
  Terminal,
} from "lucide-react";
import { MarketplaceView } from "./components/MarketplaceView.js";
import { api } from "./lib/api.js";

const ImportView = lazy(() =>
  import("./components/ImportView.js").then((m) => ({ default: m.ImportView })),
);
const StudioView = lazy(() =>
  import("./components/StudioView.js").then((m) => ({ default: m.StudioView })),
);
const EvalLabView = lazy(() =>
  import("./components/EvalLabView.js").then((m) => ({ default: m.EvalLabView })),
);
const DependencyGraphView = lazy(() =>
  import("./components/DependencyGraphView.js").then((m) => ({
    default: m.DependencyGraphView,
  })),
);
const SchemaCliView = lazy(() =>
  import("./components/SchemaCliView.js").then((m) => ({
    default: m.SchemaCliView,
  })),
);

type ActiveTab = "marketplace" | "import" | "studio" | "eval" | "graph" | "schema";

const NAV_ITEMS: Array<{
  id: ActiveTab;
  label: string;
  shortcut: string;
  icon: typeof Store;
}> = [
  { id: "marketplace", label: "Marketplace", shortcut: "1", icon: Store },
  { id: "import", label: "Import & Analyze", shortcut: "2", icon: FolderInput },
  { id: "studio", label: "Authoring Studio", shortcut: "3", icon: Code2 },
  { id: "eval", label: "Evaluation Lab", shortcut: "4", icon: FlaskConical },
  { id: "graph", label: "Dependency Graph", shortcut: "5", icon: GitBranch },
  { id: "schema", label: "Schema & CLI", shortcut: "6", icon: Terminal },
];

export function App() {
  const [tab, setTab] = useState<ActiveTab>("marketplace");
  const [theme, setTheme] = useState<"dark" | "light">("dark");
  const [skills, setSkills] = useState<SkillCatalogRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [sandbox, setSandbox] = useState<SandboxStatus | null>(null);
  const [adapters, setAdapters] = useState<ModelAdapterInfo[]>([]);
  const [studioDraft, setStudioDraft] = useState<SkillPackage | null>(null);
  const [evalSkillId, setEvalSkillId] = useState<string | null>(null);
  const searchInputRef = useRef<HTMLInputElement | null>(null);

  const loadAll = useCallback(async () => {
    try {
      const [health, list] = await Promise.all([api.getHealth(), api.listSkills()]);
      setSandbox(health.sandbox);
      setAdapters(health.modelAdapters);
      setSkills(list.skills);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  useEffect(() => {
    document.documentElement.setAttribute("data-theme", theme);
  }, [theme]);

  useEffect(() => {
    function onKeyDown(e: KeyboardEvent) {
      const target = e.target as HTMLElement | null;
      const isTyping =
        target?.tagName === "INPUT" ||
        target?.tagName === "TEXTAREA" ||
        target?.tagName === "SELECT" ||
        target?.isContentEditable;

      if (e.key === "/" && !isTyping) {
        e.preventDefault();
        setTab("marketplace");
        setTimeout(() => searchInputRef.current?.focus(), 30);
        return;
      }
      if (!isTyping && ["1", "2", "3", "4", "5", "6"].includes(e.key)) {
        const idx = Number(e.key) - 1;
        const nav = NAV_ITEMS[idx];
        if (nav) setTab(nav.id);
      }
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  return (
    <div className="min-h-screen flex flex-col">
      {/* Top Workbench Header */}
      <header className="sf-panel border-b sf-border sticky top-0 z-30">
        <div className="max-w-[1440px] mx-auto px-4 py-3 flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <div className="w-9 h-9 rounded-lg bg-amber-500/15 border border-amber-500/40 flex items-center justify-center text-amber-400">
              <Anvil className="w-5 h-5" />
            </div>
            <div>
              <div className="flex items-center gap-2">
                <h1 className="text-base font-bold tracking-tight">SkillForge</h1>
                <span className="font-mono text-[10px] px-1.5 py-0.5 rounded sf-inset sf-muted">
                  v0.1.0
                </span>
              </div>
              <p className="text-xs sf-muted">Build, test, and ship agent skills like software.</p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2.5">
            {sandbox && (
              <button
                type="button"
                onClick={() => setTab("schema")}
                title={sandbox.reason}
                className={`px-3 py-1.5 rounded-lg text-xs font-mono border flex items-center gap-1.5 transition ${
                  sandbox.available
                    ? "bg-emerald-500/15 text-emerald-300 border-emerald-500/40"
                    : "bg-amber-500/15 text-amber-300 border-amber-500/40"
                }`}
              >
                {sandbox.available ? (
                  <ShieldCheck className="w-3.5 h-3.5" />
                ) : (
                  <ShieldOff className="w-3.5 h-3.5" />
                )}
                <span>
                  {sandbox.available
                    ? `Sandbox: ${sandbox.runtime}`
                    : "Static-Only Mode (No Container Runtime)"}
                </span>
              </button>
            )}

            <button
              type="button"
              onClick={() => setTheme((t) => (t === "dark" ? "light" : "dark"))}
              aria-label="Toggle color theme"
              className="p-2 rounded-lg sf-panel-2 hover:border-amber-500/50"
            >
              {theme === "dark" ? (
                <Sun className="w-4 h-4 text-amber-400" />
              ) : (
                <Moon className="w-4 h-4" />
              )}
            </button>
          </div>
        </div>

        {/* Navigation Strip */}
        <nav
          aria-label="Primary workbench views"
          className="max-w-[1440px] mx-auto px-4 flex items-center gap-1 overflow-x-auto border-t sf-border"
        >
          {NAV_ITEMS.map((item) => {
            const Icon = item.icon;
            const active = tab === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => setTab(item.id)}
                className={`px-3.5 py-2.5 text-xs font-medium flex items-center gap-2 border-b-2 whitespace-nowrap transition ${
                  active
                    ? "border-amber-500 text-amber-400"
                    : "border-transparent sf-muted hover:text-white"
                }`}
              >
                <Icon className="w-3.5 h-3.5" />
                <span>{item.label}</span>
                <kbd className="hidden sm:inline font-mono text-[10px] px-1 rounded sf-inset sf-muted">
                  {item.shortcut}
                </kbd>
              </button>
            );
          })}
        </nav>
      </header>

      {/* Main Workbench Content */}
      <main className="flex-1 max-w-[1440px] w-full mx-auto px-4 py-5">
        <Suspense
          fallback={
            <div className="sf-panel rounded-xl p-8 text-center text-xs sf-muted">
              Loading workbench module…
            </div>
          }
        >
          {tab === "marketplace" && (
            <MarketplaceView
              skills={skills}
              loading={loading}
              searchInputRef={searchInputRef}
              onOpenStudio={(sk) => {
                setStudioDraft(sk);
                setTab("studio");
              }}
              onRunEval={(id) => {
                setEvalSkillId(id);
                setTab("eval");
              }}
            />
          )}

          {tab === "import" && (
            <ImportView
              onSkillSaved={loadAll}
              onOpenInStudio={(sk) => {
                setStudioDraft(sk);
                setTab("studio");
              }}
            />
          )}

          {tab === "studio" && (
            <StudioView
              skills={skills}
              activeDraft={studioDraft}
              onDraftChange={setStudioDraft}
              onSaved={loadAll}
            />
          )}

          {tab === "eval" && (
            <EvalLabView
              skills={skills}
              initialSkillId={evalSkillId}
              sandboxStatus={sandbox}
              modelAdapters={adapters}
              onEvaluated={loadAll}
            />
          )}

          {tab === "graph" && <DependencyGraphView />}

          {tab === "schema" && <SchemaCliView sandboxStatus={sandbox} />}
        </Suspense>
      </main>
    </div>
  );
}
