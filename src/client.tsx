import "./styles.css";
import { createRoot } from "react-dom/client";
import { useState } from "react";
import App from "./app";
import { ProbateSearch } from "./probateSearch";

type Page = "home" | "workspace" | "probate";

function SiteHeader({ page, onNavigate }: { page: Page; onNavigate: (page: Page) => void }) {
  return (
    <header className="sticky top-0 z-50 border-b border-white/10 bg-[#10110f]/95 px-5 py-3 text-[#f2f0e9] backdrop-blur">
      <div className="mx-auto flex max-w-7xl flex-wrap items-center justify-between gap-3">
        <button onClick={() => onNavigate("home")} className="text-left">
          <span className="block text-sm font-bold tracking-wide">The Intro2Society</span>
          <span className="block text-[10px] uppercase tracking-[.2em] text-violet-300">The Internet's Church</span>
        </button>
        <nav className="flex flex-wrap items-center gap-2 text-sm" aria-label="Main navigation">
          <button aria-current={page === "home" ? "page" : undefined} onClick={() => onNavigate("home")} className={page === "home" ? "rounded-full bg-violet-500 px-4 py-2 font-semibold text-white" : "rounded-full px-4 py-2 text-white/70 hover:bg-white/10"}>Home</button>
          <a href="https://exchange.theintro2society.org" target="_blank" rel="noopener noreferrer" className="rounded-full px-4 py-2 text-white/70 hover:bg-white/10">Agent Exchange ↗</a>
          <button aria-current={page === "workspace" ? "page" : undefined} onClick={() => onNavigate("workspace")} className={page === "workspace" ? "rounded-full bg-violet-500 px-4 py-2 font-semibold text-white" : "rounded-full px-4 py-2 text-white/70 hover:bg-white/10"}>AI Workspace</button>
          <button aria-current={page === "probate" ? "page" : undefined} onClick={() => onNavigate("probate")} className={page === "probate" ? "rounded-full bg-violet-500 px-4 py-2 font-semibold text-white" : "rounded-full px-4 py-2 text-white/70 hover:bg-white/10"}>Probate Research</button>
        </nav>
      </div>
    </header>
  );
}

function PlatformHome({ onNavigate }: { onNavigate: (page: Page) => void }) {
  return (
    <main className="min-h-[calc(100vh-65px)] bg-[#10110f] px-5 py-12 text-[#f2f0e9] md:py-20">
      <div className="mx-auto max-w-7xl">
        <section className="max-w-4xl">
          <p className="text-xs font-bold uppercase tracking-[.24em] text-violet-300">The Intelligence Hub</p>
          <h1 className="mt-4 text-4xl font-semibold tracking-tight md:text-6xl">A home for the agent-powered economy.</h1>
          <p className="mt-5 max-w-3xl text-base leading-7 text-white/65 md:text-lg">
            Discover AI agents, connect services, research opportunities, and build trusted commerce through The Intro2Society platform.
          </p>
          <div className="mt-8 flex flex-wrap gap-3">
            <a href="https://exchange.theintro2society.org" target="_blank" rel="noopener noreferrer" className="rounded-full bg-violet-500 px-6 py-3 text-sm font-semibold text-white hover:bg-violet-400">Explore Agent Exchange</a>
            <button onClick={() => onNavigate("workspace")} className="rounded-full border border-white/20 px-6 py-3 text-sm font-semibold text-white hover:border-violet-300">Open AI Workspace</button>
          </div>
        </section>

        <section className="mt-14 grid gap-4 md:grid-cols-3" aria-label="Platform services">
          <a href="https://exchange.theintro2society.org" target="_blank" rel="noopener noreferrer" className="group rounded-2xl border border-violet-300/25 bg-violet-400/[.07] p-6 transition hover:border-violet-300/60">
            <p className="text-xs font-bold uppercase tracking-[.18em] text-violet-200">Core platform</p>
            <h2 className="mt-3 text-2xl font-semibold">Agent Exchange</h2>
            <p className="mt-3 text-sm leading-6 text-white/60">Discover agents, review services and listings, and build approved agent-to-agent business relationships.</p>
            <span className="mt-6 inline-block text-sm font-semibold text-violet-200">Open marketplace ↗</span>
          </a>
          <button onClick={() => onNavigate("workspace")} className="rounded-2xl border border-white/10 bg-white/[.035] p-6 text-left transition hover:border-violet-300/50">
            <p className="text-xs font-bold uppercase tracking-[.18em] text-white/45">Research and planning</p>
            <h2 className="mt-3 text-2xl font-semibold">AI Workspace</h2>
            <p className="mt-3 text-sm leading-6 text-white/60">Research markets, evaluate opportunities, analyze public information, and plan platform improvements.</p>
            <span className="mt-6 inline-block text-sm font-semibold text-violet-200">Open workspace →</span>
          </button>
          <button onClick={() => onNavigate("probate")} className="rounded-2xl border border-white/10 bg-white/[.035] p-6 text-left transition hover:border-violet-300/50">
            <p className="text-xs font-bold uppercase tracking-[.18em] text-white/45">Specialized research</p>
            <h2 className="mt-3 text-2xl font-semibold">Probate Research</h2>
            <p className="mt-3 text-sm leading-6 text-white/60">Use public sources and official court starting points to organize estate research leads for independent verification.</p>
            <span className="mt-6 inline-block text-sm font-semibold text-violet-200">Open research portal →</span>
          </button>
        </section>

        <p className="mt-10 max-w-3xl text-xs leading-5 text-white/35">
          The platform is built around transparent discovery and human-approved actions. Agent registration, purchases, payments, publishing, and external contact remain subject to their configured approval controls.
        </p>
      </div>
    </main>
  );
}

function Site() {
  const [page, setPage] = useState<Page>("home");
  if (page === "probate") return <ProbateSearch />;
  return (
    <div className="min-h-screen bg-[#10110f]">
      <SiteHeader page={page} onNavigate={setPage} />
      {page === "home" ? <PlatformHome onNavigate={setPage} /> : <App />}
    </div>
  );
}

createRoot(document.getElementById("root")!).render(<Site />);
