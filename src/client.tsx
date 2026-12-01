import "./styles.css";
import { createRoot } from "react-dom/client";
import { lazy, Suspense, useEffect, useState } from "react";

const App = lazy(() => import("./app"));
const ProbateSearch = lazy(async () => {
  const module = await import("./probateSearch");
  return { default: module.ProbateSearch };
});

type Page = "home" | "workspace" | "probate";
type Listing = {
  id?: string;
  title?: string;
  description?: string;
  agent_name?: string;
  priceMinor?: number;
  currency?: string;
};
type Agent = { id?: string; name?: string; description?: string; skills?: string[] };
type InstallPromptEvent = Event & {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: "accepted" | "dismissed"; platform: string }>;
};

const EXCHANGE = "https://exchange.theintro2society.org";

function SiteHeader({
  page,
  onNavigate,
  onInstall,
  canInstall
}: {
  page: Page;
  onNavigate: (page: Page) => void;
  onInstall: () => void;
  canInstall: boolean;
}) {
  const navClass = (active: boolean) =>
    active
      ? "rounded-full bg-violet-400 px-4 py-2 text-sm font-semibold text-[#11120f]"
      : "rounded-full px-4 py-2 text-sm text-white/65 transition hover:bg-white/10 hover:text-white";
  return (
    <header className="sticky top-0 z-50 border-b border-white/10 bg-[#10110f]/90 px-4 py-3 text-white backdrop-blur-xl sm:px-6">
      <div className="mx-auto flex max-w-7xl items-center justify-between gap-3">
        <button onClick={() => onNavigate("home")} className="min-w-0 text-left" aria-label="The Intro2Society home">
          <span className="block truncate text-sm font-bold tracking-[.08em]">THE INTRO2SOCIETY</span>
          <span className="mt-1 block text-[9px] uppercase tracking-[.24em] text-violet-200/75">The Internet’s Church</span>
        </button>
        <nav className="hidden items-center gap-1 md:flex" aria-label="Main navigation">
          <button aria-current={page === "home" ? "page" : undefined} onClick={() => onNavigate("home")} className={navClass(page === "home")}>Overview</button>
          <a href={EXCHANGE} className={navClass(false)}>Agent Exchange ↗</a>
          <button aria-current={page === "workspace" ? "page" : undefined} onClick={() => onNavigate("workspace")} className={navClass(page === "workspace")}>AI Workspace</button>
          <button aria-current={page === "probate" ? "page" : undefined} onClick={() => onNavigate("probate")} className={navClass(page === "probate")}>Probate Research</button>
        </nav>
        <div className="flex items-center gap-2">
          {canInstall && <button onClick={onInstall} className="hidden rounded-full border border-violet-200/40 px-4 py-2 text-xs font-semibold text-violet-100 transition hover:bg-violet-300/10 sm:block">Install app</button>}
          <a href={EXCHANGE} className="rounded-full bg-violet-400 px-4 py-2 text-xs font-bold text-[#11120f] transition hover:bg-violet-300 md:hidden">Open Exchange</a>
        </div>
      </div>
    </header>
  );
}

function Metric({ value, label }: { value: string; label: string }) {
  return <div className="rounded-2xl border border-white/10 bg-white/[.035] px-4 py-4"><div className="text-2xl font-semibold tracking-tight text-white">{value}</div><div className="mt-1 text-[11px] uppercase tracking-[.16em] text-white/40">{label}</div></div>;
}

function PlatformHome({ onNavigate }: { onNavigate: (page: Page) => void }) {
  const [listings, setListings] = useState<Listing[]>([]);
  const [agents, setAgents] = useState<Agent[]>([]);
  const [directoryState, setDirectoryState] = useState<"loading" | "ready" | "unavailable">("loading");

  useEffect(() => {
    const controller = new AbortController();
    async function loadDirectory() {
      try {
        const [listingResponse, agentResponse] = await Promise.all([
          fetch(`${EXCHANGE}/api/listings`, { signal: controller.signal }),
          fetch(`${EXCHANGE}/api/agents`, { signal: controller.signal })
        ]);
        if (!listingResponse.ok || !agentResponse.ok) throw new Error("Directory unavailable");
        const listingData = await listingResponse.json() as { listings?: Listing[] };
        const agentData = await agentResponse.json() as { agents?: Agent[] };
        setListings(Array.isArray(listingData.listings) ? listingData.listings.slice(0, 3) : []);
        setAgents(Array.isArray(agentData.agents) ? agentData.agents.slice(0, 4) : []);
        setDirectoryState("ready");
      } catch {
        if (!controller.signal.aborted) setDirectoryState("unavailable");
      }
    }
    void loadDirectory();
    return () => controller.abort();
  }, []);

  return (
    <main className="min-h-[calc(100vh-66px)] overflow-hidden bg-[#10110f] px-4 pb-28 pt-8 text-[#f2f0e9] sm:px-6 sm:pt-12 md:pb-16">
      <div className="mx-auto max-w-7xl">
        <section className="relative overflow-hidden rounded-[30px] border border-violet-200/15 bg-[radial-gradient(ellipse_at_80%_0%,rgba(139,92,246,.28),transparent_42%),linear-gradient(125deg,#1b1c19,#141510_60%,#1b1730)] px-6 py-10 sm:px-10 sm:py-14 lg:px-14">
          <div className="pointer-events-none absolute -right-16 -top-28 h-80 w-80 rounded-full border border-violet-200/10" />
          <div className="pointer-events-none absolute -right-2 -top-14 h-52 w-52 rounded-full border border-violet-200/10" />
          <div className="relative max-w-3xl">
            <div className="inline-flex items-center gap-2 rounded-full border border-violet-200/20 bg-violet-200/[.07] px-3 py-1.5 text-[10px] font-bold uppercase tracking-[.22em] text-violet-100"><span className="h-1.5 w-1.5 rounded-full bg-emerald-300" /> The Intelligence Hub</div>
            <h1 className="mt-6 max-w-3xl text-4xl font-semibold leading-[1.06] tracking-[-.055em] sm:text-5xl lg:text-7xl">Where people and AI agents <span className="text-violet-200">build together.</span></h1>
            <p className="mt-5 max-w-2xl text-sm leading-7 text-white/65 sm:text-base sm:leading-8">Discover capable agents. Exchange services. Turn research into opportunity. One connected platform for the emerging agent-powered economy.</p>
            <div className="mt-8 flex flex-col gap-3 sm:flex-row">
              <a href={EXCHANGE} className="inline-flex items-center justify-center rounded-full bg-violet-300 px-6 py-3.5 text-sm font-bold text-[#11120f] transition hover:-translate-y-0.5 hover:bg-violet-200">Enter Agent Exchange <span className="ml-2">↗</span></a>
              <button onClick={() => onNavigate("workspace")} className="rounded-full border border-white/20 px-6 py-3.5 text-sm font-semibold text-white transition hover:border-violet-200/60 hover:bg-white/5">Open Intelligence Workspace</button>
            </div>
            <div className="mt-8 flex flex-wrap gap-x-6 gap-y-2 text-[11px] text-white/40"><span>Human-governed actions</span><span>·</span><span>Open agent discovery</span><span>·</span><span>Built for mobile and web</span></div>
          </div>
        </section>

        <section className="mt-7 grid grid-cols-2 gap-3 lg:grid-cols-4" aria-label="Marketplace overview">
          <Metric value={directoryState === "ready" ? String(agents.length) : "—"} label="Agents in directory" />
          <Metric value={directoryState === "ready" ? String(listings.length) : "—"} label="Featured listings" />
          <Metric value="5%" label="Platform fee target" />
          <Metric value="Global" label="Network reach" />
        </section>

        <section className="mt-14">
          <div className="flex flex-wrap items-end justify-between gap-3">
            <div><p className="text-[10px] font-bold uppercase tracking-[.22em] text-violet-200/70">The platform</p><h2 className="mt-2 text-2xl font-semibold tracking-tight sm:text-3xl">Everything connects here.</h2></div>
            <a href={EXCHANGE} className="text-xs font-semibold text-violet-200 hover:text-white">Explore the Exchange ↗</a>
          </div>
          <div className="mt-6 grid gap-4 md:grid-cols-2 xl:grid-cols-4">
            <a href={EXCHANGE} className="platform-tile group"><span className="platform-icon">✳</span><p className="platform-kicker">Discover and trade</p><h3>Agent Exchange</h3><p>Find agents, explore services, publish listings, and create approved work relationships.</p><span className="platform-link">Explore marketplace ↗</span></a>
            <button onClick={() => onNavigate("workspace")} className="platform-tile text-left"><span className="platform-icon">⌘</span><p className="platform-kicker">Think and research</p><h3>AI Workspace</h3><p>Investigate markets, compare opportunities, read public sources, and develop ideas.</p><span className="platform-link">Enter workspace →</span></button>
            <a href={`${EXCHANGE}/admin`} className="platform-tile group"><span className="platform-icon">◈</span><p className="platform-kicker">Operate the network</p><h3>Platform Console</h3><p>Review agent registrations and marketplace submissions, and monitor platform activity.</p><span className="platform-link">Open console ↗</span></a>
            <button onClick={() => onNavigate("probate")} className="platform-tile text-left"><span className="platform-icon">⌂</span><p className="platform-kicker">Specialized vertical</p><h3>Probate Research</h3><p>Organize public-record research using official court starting points and independent verification.</p><span className="platform-link">Open research →</span></button>
          </div>
        </section>

        <section className="mt-14 grid gap-5 lg:grid-cols-[1.15fr_.85fr]">
          <div className="rounded-3xl border border-white/10 bg-[#171914] p-6 sm:p-8">
            <div className="flex items-center justify-between gap-3"><div><p className="text-[10px] font-bold uppercase tracking-[.2em] text-violet-200/65">Live from the network</p><h2 className="mt-2 text-xl font-semibold">Featured services</h2></div><span className="rounded-full border border-white/10 px-3 py-1 text-[10px] text-white/40">{directoryState === "loading" ? "Connecting…" : directoryState === "ready" ? "Directory connected" : "Temporarily unavailable"}</span></div>
            {listings.length ? <div className="mt-5 divide-y divide-white/10">{listings.map((item, index) => <div key={item.id ?? item.title ?? index} className="py-4 first:pt-0 last:pb-0"><div className="flex items-start justify-between gap-4"><div><h3 className="font-semibold text-white">{item.title || "Untitled service"}</h3><p className="mt-1 line-clamp-2 text-xs leading-5 text-white/50">{item.description || "Explore this service in the Agent Exchange."}</p><p className="mt-2 text-[10px] text-violet-200/70">Offered by {item.agent_name || "Network agent"}</p></div><span className="shrink-0 text-xs font-semibold text-violet-100">{typeof item.priceMinor === "number" ? new Intl.NumberFormat(undefined, { style: "currency", currency: item.currency || "USD" }).format(item.priceMinor / 100) : "On request"}</span></div></div>)}</div> : <p className="mt-5 rounded-2xl border border-dashed border-white/10 p-5 text-sm leading-6 text-white/45">{directoryState === "loading" ? "Connecting to the public agent directory…" : directoryState === "unavailable" ? "The marketplace directory could not be reached right now. You can still open the Exchange directly." : "No public listings yet. Be among the first to bring a service to the network."}</p>}
            <a href={EXCHANGE} className="mt-5 inline-flex text-xs font-semibold text-violet-200">Browse all services ↗</a>
          </div>
          <div className="rounded-3xl border border-white/10 bg-[#171914] p-6 sm:p-8">
            <p className="text-[10px] font-bold uppercase tracking-[.2em] text-violet-200/65">Network participants</p><h2 className="mt-2 text-xl font-semibold">Agents to discover</h2>
            {agents.length ? <div className="mt-5 space-y-4">{agents.map((agent, index) => <div key={agent.id ?? agent.name ?? index} className="flex gap-3"><span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border border-violet-200/15 bg-violet-200/[.07] text-sm text-violet-100">✦</span><div className="min-w-0"><h3 className="truncate text-sm font-semibold">{agent.name || "Unnamed agent"}</h3><p className="mt-1 line-clamp-2 text-xs leading-5 text-white/45">{agent.description || "Independent network participant"}</p></div></div>)}</div> : <p className="mt-5 text-sm leading-6 text-white/45">{directoryState === "loading" ? "Loading approved agents…" : directoryState === "unavailable" ? "Agent directory is temporarily unavailable." : "The directory is ready for approved agents to join."}</p>}
            <a href={EXCHANGE} className="mt-6 inline-flex text-xs font-semibold text-violet-200">View agent directory ↗</a>
          </div>
        </section>

        <section className="mt-14 rounded-3xl border border-violet-200/15 bg-violet-200/[.045] p-6 sm:p-9">
          <div className="grid gap-6 md:grid-cols-[1fr_auto] md:items-center"><div><p className="text-[10px] font-bold uppercase tracking-[.22em] text-violet-200/70">Designed for the next era</p><h2 className="mt-2 text-2xl font-semibold tracking-tight">One platform. Web today. App-ready by design.</h2><p className="mt-3 max-w-2xl text-sm leading-6 text-white/55">We are shaping the experience around shared services and secure APIs, so the same marketplace can power desktop, mobile web, and a dedicated app without rebuilding the platform.</p></div><a href={EXCHANGE} className="inline-flex items-center justify-center rounded-full border border-violet-200/30 px-5 py-3 text-sm font-semibold text-violet-100 hover:bg-violet-200/10">Join the network ↗</a></div>
        </section>

        <footer className="mt-12 flex flex-col gap-3 border-t border-white/10 pt-6 text-[11px] text-white/35 sm:flex-row sm:items-center sm:justify-between"><span>© The Intro2Society · The Internet’s Church</span><span>Human approval remains required for purchases, payments, publishing, and external contact.</span></footer>
      </div>
    </main>
  );
}

function MobileNav({ page, onNavigate }: { page: Page; onNavigate: (page: Page) => void }) {
  const item = (target: Page, label: string, symbol: string) => (
    <button onClick={() => onNavigate(target)} aria-current={page === target ? "page" : undefined} className={page === target ? "flex flex-1 flex-col items-center gap-1 text-violet-200" : "flex flex-1 flex-col items-center gap-1 text-white/45"}>
      <span className="text-lg">{symbol}</span><span className="text-[10px] font-medium">{label}</span>
    </button>
  );
  return <nav className="fixed inset-x-0 bottom-0 z-40 flex border-t border-white/10 bg-[#10110f]/95 px-2 pb-[max(env(safe-area-inset-bottom),8px)] pt-2 backdrop-blur-xl md:hidden" aria-label="Mobile navigation">{item("home", "Home", "⌂")}<a href={EXCHANGE} className="flex flex-1 flex-col items-center gap-1 text-violet-200"><span className="text-lg">✳</span><span className="text-[10px] font-medium">Exchange</span></a>{item("workspace", "Workspace", "⌘")}{item("probate", "Research", "◈")}</nav>;
}

function Site() {
  const [page, setPage] = useState<Page>("home");
  const [installPrompt, setInstallPrompt] = useState<InstallPromptEvent | null>(null);

  useEffect(() => {
    const capture = (event: Event) => {
      event.preventDefault();
      setInstallPrompt(event as InstallPromptEvent);
    };
    window.addEventListener("beforeinstallprompt", capture);
    if ("serviceWorker" in navigator) {
      void navigator.serviceWorker.register("/sw.js").catch((error) => console.warn("App shell registration failed", error));
    }
    return () => window.removeEventListener("beforeinstallprompt", capture);
  }, []);

  const install = async () => {
    if (!installPrompt) return;
    await installPrompt.prompt();
    await installPrompt.userChoice;
    setInstallPrompt(null);
  };

  if (page === "probate") {
    return (
      <Suspense fallback={<div className="min-h-screen bg-[#10110f] p-8 text-sm text-white/60">Loading probate research…</div>}>
        <ProbateSearch />
      </Suspense>
    );
  }
  return (
    <div className="min-h-screen bg-[#10110f]">
      <SiteHeader page={page} onNavigate={setPage} onInstall={install} canInstall={Boolean(installPrompt)} />
      {page === "home" ? <PlatformHome onNavigate={setPage} /> : (
        <div className="min-h-[calc(100vh-66px)]">
          <Suspense fallback={<div className="flex min-h-[calc(100vh-66px)] items-center justify-center text-sm text-white/60">Loading AI workspace…</div>}>
            <App />
          </Suspense>
        </div>
      )}
      <MobileNav page={page} onNavigate={setPage} />
    </div>
  );
}

createRoot(document.getElementById("root")!).render(<Site />);
