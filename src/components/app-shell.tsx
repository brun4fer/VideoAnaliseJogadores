"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useState } from "react";
import { AlertTriangle, ArrowLeft, BarChart3, Home, LockKeyhole, LogOut, Map, Plus, UsersRound } from "lucide-react";
import { cn } from "@/lib/cn";
import { apiFetch } from "@/lib/http";
import { PwaInstallButton } from "@/components/pwa-install-button";
import { ManagementAccessDialog } from "@/components/management-access-dialog";
import { Button, Label, Panel } from "@/components/ui";
import { accessAreaForPath, type AccessArea } from "@/lib/access-areas";

const links = [
  { href: "/", label: "Matches", icon: Home, area: "matches" as const },
  { href: "/matches/new", label: "New match", icon: Plus, area: "newMatch" as const },
  { href: "/maps", label: "Maps", icon: Map, area: "maps" as const },
  { href: "/reports", label: "Reports", icon: BarChart3, area: "reports" as const },
  { href: "/structure", label: "Squad", icon: UsersRound, area: "squad" as const },
];
const PORTAL_URL = "https://ap-football-portal.vercel.app";

type Account = { name: string; teamName: string | null; accessControl: { globalUnlocked: boolean; unlockedAreas: AccessArea[] } };
type Presence = { activeElsewhere: boolean; otherActiveSessions: number };

export function AppShell({ children }: { children: React.ReactNode }) {
  const pathname = usePathname();
  const [account, setAccount] = useState<Account | null>(null);
  const [showManagementAccess, setShowManagementAccess] = useState(false);
  const [pendingHref, setPendingHref] = useState<string | null>(null);
  const [pendingArea, setPendingArea] = useState<AccessArea | null>(null);
  const [presence, setPresence] = useState<Presence | null>(null);
  const [presenceAcknowledged, setPresenceAcknowledged] = useState(false);
  const isPublic = pathname === "/login" || pathname === "/register";
  const currentArea = accessAreaForPath(pathname);

  function isUnlocked(next: Account, area: AccessArea | null) {
    return !area || next.accessControl.globalUnlocked || next.accessControl.unlockedAreas.includes(area);
  }

  useEffect(() => {
    if (!isPublic) apiFetch<Account>("/api/account").then((next) => {
      setAccount(next);
      if (!isUnlocked(next, currentArea)) {
        setPendingArea(currentArea);
        setShowManagementAccess(true);
      }
    }).catch(() => undefined);
  }, [currentArea, isPublic, pathname]);

  useEffect(() => {
    if (isPublic) return;
    let stopped = false;

    async function heartbeat() {
      try {
        const next = await apiFetch<Presence>("/api/presence", { method: "POST" });
        if (stopped) return;
        setPresence(next);
        if (!next.activeElsewhere) setPresenceAcknowledged(false);
      } catch {
        // Authentication failures are already handled by apiFetch. A temporary
        // network failure should not interrupt the user's analysis workspace.
      }
    }

    void heartbeat();
    const timer = window.setInterval(() => void heartbeat(), 20_000);
    const refreshPresence = () => void heartbeat();
    window.addEventListener("focus", refreshPresence);
    document.addEventListener("visibilitychange", refreshPresence);
    return () => {
      stopped = true;
      window.clearInterval(timer);
      window.removeEventListener("focus", refreshPresence);
      document.removeEventListener("visibilitychange", refreshPresence);
    };
  }, [isPublic]);

  if (isPublic) return <main className="min-h-screen">{children}</main>;

  async function logout() {
    await apiFetch("/api/auth/logout", { method: "POST" });
    window.location.href = "/login";
  }

  return <div className="min-h-screen">
    <header className="sticky top-0 z-40 border-b border-white/10 bg-pitch-950/90 backdrop-blur-xl">
      <div className="mx-auto flex max-w-[1800px] items-center justify-between gap-2 px-2 py-2 sm:px-4">
        <Link href="/" className="flex min-w-0 shrink-0 items-center gap-3">
          <span className="flex h-9 w-9 items-center justify-center rounded-lg border border-amber-300/30 bg-amber-300/10 text-amber-200 shadow-glow"><UsersRound size={20} /></span>
          <span className="min-w-0"><span className="block truncate text-sm font-semibold text-amber-100">{account?.teamName?.toUpperCase() || "AP · OUR TEAM PERFORMANCE"}</span><span className="block truncate text-xs text-slate-400">{account?.name || "Our Team Performance"}</span></span>
        </Link>
        <div className="flex min-w-0 items-center gap-2"><a href={PORTAL_URL} target="_blank" rel="noreferrer" className="inline-flex h-9 shrink-0 items-center gap-2 rounded-md px-2 text-xs text-amber-100 transition hover:bg-amber-300/10 hover:text-amber-200" title="Abrir o All-in-One Football Ecosystem fora desta aplicação"><ArrowLeft size={16}/><span className="hidden 2xl:inline">All-in-One</span></a><nav className="flex min-w-0 items-center gap-1 overflow-x-auto rounded-lg border border-white/10 bg-white/[.03] p-1">
          {links.map(({ href, label, icon: Icon, area }) => {
            const active = href === "/" ? pathname === "/" : pathname.startsWith(href);
            return <Link key={href} href={href} onClick={(event) => {
              if (account && !isUnlocked(account, area)) {
                event.preventDefault();
                setPendingHref(href);
                setPendingArea(area);
                setShowManagementAccess(true);
              }
            }} className={cn("inline-flex h-9 shrink-0 items-center gap-2 rounded-md px-3 text-sm text-slate-300 transition hover:bg-white/[.08] hover:text-white", active && "bg-amber-300/10 text-amber-100 ring-1 ring-amber-300/20")}><Icon size={16} /><span className="hidden sm:inline">{label}</span>{account && !isUnlocked(account, area) ? <LockKeyhole size={10} className="text-amber-300" aria-label="Locked"/> : null}</Link>;
          })}
        </nav><PwaInstallButton/><button type="button" aria-label="Sign out" onClick={() => void logout()} className="flex h-9 w-9 shrink-0 items-center justify-center rounded-md text-slate-400 hover:bg-white/[.08] hover:text-white"><LogOut size={16}/></button></div>
      </div>
    </header>
    <main className="mx-auto max-w-[1800px] px-2 py-3 sm:px-4">{children}</main>
    {presence?.activeElsewhere && !presenceAcknowledged ? <div className="fixed inset-0 z-[110] flex items-center justify-center bg-black/80 p-4 backdrop-blur-md" role="alertdialog" aria-modal="true" aria-labelledby="concurrent-access-title" aria-describedby="concurrent-access-description">
      <Panel className="w-full max-w-lg overflow-hidden border-amber-300/30 bg-pitch-950 p-5 shadow-2xl sm:p-6">
        <div className="flex h-11 w-11 items-center justify-center rounded-lg border border-amber-300/30 bg-amber-300/10 text-amber-200"><AlertTriangle size={22}/></div>
        <Label className="mt-4 block text-amber-300/70">Concurrent access detected</Label>
        <h2 id="concurrent-access-title" className="mt-1 text-xl font-bold text-white">Another user is currently active</h2>
        <p id="concurrent-access-description" className="mt-2 text-sm leading-relaxed text-slate-400">This account is already being used in another browser or device. Editing matches at the same time can create conflicting analysis data. Please coordinate with the other user before continuing.</p>
        {presence.otherActiveSessions > 1 ? <p className="mt-2 text-xs text-amber-200">{presence.otherActiveSessions} other active sessions were detected.</p> : null}
        <div className="mt-5 flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
          <Button onClick={() => setPresenceAcknowledged(true)}>Continue anyway</Button>
          <Button variant="primary" onClick={() => void logout()}><LogOut size={15}/>Sign out</Button>
        </div>
      </Panel>
    </div> : null}
    {showManagementAccess && account && pendingArea ? <ManagementAccessDialog area={pendingArea} canDismiss={isUnlocked(account, currentArea)} onDismiss={() => { setShowManagementAccess(false); setPendingHref(null); setPendingArea(null); }} onUnlocked={(accessControl) => {
      setAccount({ ...account, accessControl });
      setShowManagementAccess(false);
      const target = pendingHref;
      setPendingHref(null);
      setPendingArea(null);
      if (target && target !== pathname) window.location.href = target;
      else if (currentArea) window.location.reload();
    }}/>: null}
  </div>;
}
