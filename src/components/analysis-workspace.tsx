"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useRef, useState, type CSSProperties, type RefObject } from "react";
import { Archive, ArrowLeft, ChevronLeft, ChevronRight, Clock3, Cloud, FileVideo, FolderOpen, GripVertical, Loader2, Pause, Pencil, Play, RefreshCw, Settings2, Tags, Trash2, Upload, UserRound, X } from "lucide-react";
import JSZip from "jszip";

import { Badge, Button, Label, Panel } from "@/components/ui";
import { useVideoKeyboardSeek, VideoFullscreenButton } from "@/components/video-controls";
import { downloadBlob, safe } from "@/lib/action-video-export";
import { actionResultColor, actionTypeByKey } from "@/lib/action-types";
import type { ActionRecord, MatchDetail, PlayerRecord } from "@/lib/domain";
import { isExportPickerCancellation, pickExportDirectory, toCsv, writeBlobToDirectory } from "@/lib/export-directory";
import { apiFetch } from "@/lib/http";
import { getRememberedMatchVideo, rememberMatchVideo } from "@/lib/local-video-store";
import { getMatchPeriodAtTime, matchPeriodLabel, periodMarkers, type PeriodMarkerKey } from "@/lib/match-periods";
import { playerPositionGroup, playerPositionLabel, type PlayerPositionGroup } from "@/lib/player-positions";
import { attachCloudVideo, getCloudVideoLibrary, getRemoteVideoUrl, uploadMatchVideo, type CloudVideoAsset } from "@/lib/remote-video-store";
import { SmartActionVideoExportSession } from "@/lib/smart-action-video-export";
import { formatTime, roundTime } from "@/lib/time";
import { BroadcastScoreboard } from "@/components/broadcast-scoreboard";
import { ScoreboardSettings } from "@/components/scoreboard-settings";
import { useSoundPreference, VideoAudioToggle } from "@/components/video-audio-toggle";
import type { BroadcastState } from "@/lib/scoreboard";

export function AnalysisWorkspace({ matchId }: { matchId: string }) {
  const router = useRouter();
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const videoPanelRef = useRef<HTMLDivElement | null>(null);
  const videoWorkspaceRef = useRef<HTMLDivElement | null>(null);
  const fileRef = useRef<HTMLInputElement | null>(null);
  const flashTimer = useRef<number | null>(null);
  const uploadAbort = useRef<AbortController | null>(null);
  const [match, setMatch] = useState<MatchDetail | null>(null);
  const [sourceUrl, setSourceUrl] = useState<string | null>(null);
  const [duration, setDuration] = useState(0);
  const [currentTime, setCurrentTime] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [rate, setRate] = useState(1);
  const [filterPlayerId, setFilterPlayerId] = useState("all");
  const [previewEnd, setPreviewEnd] = useState<number | null>(null);
  const [taggingPlayerIds, setTaggingPlayerIds] = useState<string[]>([]);
  const [recentPlayerId, setRecentPlayerId] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [exporting, setExporting] = useState(false);
  const [exportStatus, setExportStatus] = useState("");
  const [sideHeight, setSideHeight] = useState<number>();
  const [showIdentifyPrompt, setShowIdentifyPrompt] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [uploadProgress, setUploadProgress] = useState(0);
  const [showCloudLibrary, setShowCloudLibrary] = useState(false);
  const [cloudAssets, setCloudAssets] = useState<CloudVideoAsset[]>([]);
  const [loadingCloudLibrary, setLoadingCloudLibrary] = useState(false);
  const [cloudLibraryError, setCloudLibraryError] = useState<string | null>(null);
  const [attachingAssetId, setAttachingAssetId] = useState<string | null>(null);
  const [showScoreboardSettings, setShowScoreboardSettings] = useState(false);
  const [scoreSaving, setScoreSaving] = useState(false);
  const [exportAudio, setExportAudio] = useState(true);
  const [includeScoreboard, setIncludeScoreboard] = useState(true);
  const { soundEnabled, setSoundEnabled } = useSoundPreference();

  const load = useCallback(async () => {
    try { const data = await apiFetch<MatchDetail>(`/api/matches/${matchId}`); setMatch(data); return data; }
    catch (error) { setNotice(error instanceof Error ? error.message : "Could not load the match."); }
  }, [matchId]);

  useEffect(() => {
    let active = true;
    load().then(async (data) => {
      if (!active) return;
      if (data?.video?.storageStatus === "READY") {
        const remote = await getRemoteVideoUrl(matchId, "analysis").catch(() => null);
        if (active && remote) { setSourceUrl(remote.url); setDuration(data.video!.durationSeconds); return; }
      }
      const file = await getRememberedMatchVideo(matchId).catch(() => null);
      if (active && file) setSourceUrl(URL.createObjectURL(file));
    });
    return () => { active = false; };
  }, [load, matchId]);

  useEffect(() => () => {
    if (sourceUrl) URL.revokeObjectURL(sourceUrl);
    if (flashTimer.current) window.clearTimeout(flashTimer.current);
  }, [sourceUrl]);

  useEffect(() => {
    const node = videoPanelRef.current;
    if (!node) return;
    const measure = () => setSideHeight(Math.ceil(node.getBoundingClientRect().height));
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    measure();
    return () => observer.disconnect();
  }, [sourceUrl]);

  async function chooseVideo(file?: File) {
    if (!file) return;
    if (sourceUrl) URL.revokeObjectURL(sourceUrl);
    const url = URL.createObjectURL(file);
    setSourceUrl(url);
    await rememberMatchVideo(matchId, file).catch(() => undefined);
    setUploading(true);
    setUploadProgress(0);
    const controller = new AbortController();
    uploadAbort.current = controller;
    try {
      const result = await uploadMatchVideo(matchId, file, ({ progress, detail }) => { setUploadProgress(progress); setNotice(`${detail} ${Math.round(progress * 100)}%`); }, controller.signal);
      setDuration(result.durationSeconds);
      const remote = await getRemoteVideoUrl(matchId, "analysis");
      setSourceUrl(remote.url);
      await load();
      setNotice(result.resumed ? "Video upload resumed and completed successfully." : "Video stored securely in Cloudflare R2.");
    } catch (error) {
      setNotice(error instanceof Error ? error.message : "The video could not be uploaded.");
    } finally {
      if (uploadAbort.current === controller) uploadAbort.current = null;
      setUploading(false);
    }
  }

  async function openCloudLibrary() {
    setShowCloudLibrary(true);
    setLoadingCloudLibrary(true);
    setCloudLibraryError(null);
    try {
      const result = await getCloudVideoLibrary();
      setCloudAssets(result.assets);
    } catch (error) {
      const message = error instanceof Error ? error.message : "Could not open the cloud video library.";
      setCloudLibraryError(message);
      setNotice(message);
    } finally {
      setLoadingCloudLibrary(false);
    }
  }

  async function attachSelectedCloudVideo(asset: CloudVideoAsset) {
    setAttachingAssetId(asset.id);
    try {
      await attachCloudVideo(matchId, asset.id);
      const remote = await getRemoteVideoUrl(matchId, "analysis");
      setSourceUrl(remote.url);
      setDuration(asset.durationSeconds);
      await load();
      setShowCloudLibrary(false);
      setNotice(`Cloud video attached: ${asset.fileName}`);
    } catch (error) {
      setNotice(error instanceof Error ? error.message : "Could not attach the cloud video.");
    } finally {
      setAttachingAssetId(null);
    }
  }

  function seekTo(seconds: number) {
    const video = videoRef.current;
    if (!video) return;
    const next = Math.max(0, Math.min(duration || video.duration || 0, seconds));
    setPreviewEnd(null);
    video.currentTime = next;
    setCurrentTime(next);
  }

  useVideoKeyboardSeek(videoRef, seekTo, Boolean(sourceUrl));

  async function tagPlayer(player: PlayerRecord) {
    if (!sourceUrl) return setNotice("Select this match video first.");
    if (taggingPlayerIds.includes(player.id)) return;
    const eventTimeSeconds = roundTime(videoRef.current?.currentTime ?? currentTime);
    setTaggingPlayerIds((current) => [...current, player.id]);
    try {
      const saved = await apiFetch<ActionRecord>(`/api/matches/${matchId}/actions`, { method: "POST", body: JSON.stringify({ playerId: player.id, eventTimeSeconds }) });
      setMatch((current) => current ? { ...current, playerActions: [...current.playerActions, saved].sort((a, b) => a.eventTimeSeconds - b.eventTimeSeconds) } : current);
      setRecentPlayerId(player.id);
      if (flashTimer.current) window.clearTimeout(flashTimer.current);
      flashTimer.current = window.setTimeout(() => setRecentPlayerId(null), 800);
    } catch (error) { setNotice(error instanceof Error ? error.message : "Could not save the player occurrence."); }
    finally { setTaggingPlayerIds((current) => current.filter((id) => id !== player.id)); }
  }

  async function savePlayerLayout(playerLayout: Array<{ playerId: string; group: PlayerPositionGroup | "substitutes" }>) {
    if (!match) return;
    const previous = match;
    const byId = new Map(match.squad.map((item) => [item.playerId, item]));
    setMatch({ ...match, squad: playerLayout.map(({ playerId, group }, sortOrder) => ({ ...byId.get(playerId)!, sortOrder, lineupGroup: group })) });
    try {
      setMatch(await apiFetch<MatchDetail>(`/api/matches/${matchId}`, { method: "PATCH", body: JSON.stringify({ playerLayout }) }));
      setNotice("Player groups and order saved for this match.");
    } catch (error) {
      setMatch(previous);
      setNotice(error instanceof Error ? error.message : "Could not save the player order.");
    }
  }

  async function setPeriodMarker(key: PeriodMarkerKey) {
    try {
      const saved = await apiFetch<MatchDetail>(`/api/matches/${matchId}`, { method: "PATCH", body: JSON.stringify({ [key]: roundTime(currentTime) }) });
      setMatch(saved);
      setNotice(`Match period saved at ${formatTime(currentTime)}. Occurrences were reassigned automatically.`);
    } catch (error) { setNotice(error instanceof Error ? error.message : "Could not save the match period."); }
  }

  function preview(action: ActionRecord) {
    const video = videoRef.current;
    if (!video) return setNotice("Select the video again to play this clip.");
    setPreviewEnd(action.endTimeSeconds);
    video.currentTime = action.startTimeSeconds;
    void video.play();
  }

  async function removeAction(action: ActionRecord) {
    if (!confirm(`Delete ${action.player.name}'s occurrence at ${formatTime(action.eventTimeSeconds)} and all its subactions?`)) return;
    await apiFetch(`/api/actions/${action.id}`, { method: "DELETE" });
    setMatch((current) => current ? { ...current, playerActions: current.playerActions.filter((item) => item.id !== action.id) } : current);
  }

  async function removeLastAction(action: ActionRecord | null) {
    if (!action) return;
    try {
      await apiFetch(`/api/actions/${action.id}`, { method: "DELETE" });
      setMatch((current) => current ? { ...current, playerActions: current.playerActions.filter((item) => item.id !== action.id) } : current);
      setNotice(`Last occurrence removed: ${action.player.name} at ${formatTime(action.eventTimeSeconds)}.`);
    } catch (error) { setNotice(error instanceof Error ? error.message : "Could not remove the last occurrence."); }
  }

  async function saveScore(score: BroadcastState) {
    if (!match || scoreSaving) return;
    setScoreSaving(true);
    try {
      const saved = await apiFetch<MatchDetail["scoreEvents"][number]>(`/api/matches/${match.id}/score-events`, { method: "POST", body: JSON.stringify({ timeSeconds: roundTime(currentTime), ...score }) });
      setMatch({ ...match, scoreEvents: [...match.scoreEvents, saved].sort((a, b) => a.timeSeconds - b.timeSeconds) });
    } catch (error) { setNotice(error instanceof Error ? error.message : "Could not save the scoreboard."); }
    finally { setScoreSaving(false); }
  }

  async function undoScore() {
    if (!match?.scoreEvents.length || scoreSaving) return;
    const latest = [...match.scoreEvents].sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0];
    setScoreSaving(true);
    try {
      await apiFetch(`/api/matches/${match.id}/score-events?eventId=${encodeURIComponent(latest.id)}`, { method: "DELETE" });
      setMatch({ ...match, scoreEvents: match.scoreEvents.filter((event) => event.id !== latest.id) });
    } catch (error) { setNotice(error instanceof Error ? error.message : "Could not undo the scoreboard change."); }
    finally { setScoreSaving(false); }
  }

  async function exportActions(actions: ActionRecord[]) {
    if (!match || !actions.length || exporting) return;
    const localFile = await getRememberedMatchVideo(match.id).catch(() => null);
    const source = localFile || (match.video?.storageStatus === "READY" ? (await getRemoteVideoUrl(match.id, "analysis").catch(() => null))?.url : null);
    if (!source) return setNotice("Upload this match video before exporting clips.");
    let directory = null;
    try { directory = await pickExportDirectory(); }
    catch (error) { if (isExportPickerCancellation(error)) return; return setNotice(error instanceof Error ? error.message : "Could not open the export folder."); }
    setExporting(true);
    setNotice(null);
    const matchName = `${match.club.name} vs ${match.opponentClub.name}`;
    const root = `${safe(matchName)}-${actions.length}-clips`;
    const zip = directory ? null : new JSZip();
    const rows = [["player", "period", "event", "start", "end", "subactions", "files"]];
    const exportSession = new SmartActionVideoExportSession(source);
    try {
      for (const [index, action] of actions.entries()) {
        const names = [...new Set(action.subActions.map((item) => item.actionName))];
        const folders = names.length ? names : ["Unclassified"];
        const label = names.join(" + ") || "Unclassified";
        setExportStatus(`Exporting ${index + 1} of ${actions.length}: ${action.player.name}`);
        const result = await exportSession.exportActionClip({ ...action, actionName: label }, matchName, (status) => setExportStatus(`${index + 1}/${actions.length} · ${status}`), { includeAudio: exportAudio, scoreboardMatch: includeScoreboard ? match : null });
        const fileName = `${String(index + 1).padStart(3, "0")}-${result.fileName}`;
        const paths = folders.map((folder) => `${safe(action.player.name)}/${safe(folder)}/${fileName}`);
        for (const path of paths) {
          if (directory) await writeBlobToDirectory(directory, `${root}/${path}`, result.blob);
          else zip?.file(`${root}/${path}`, result.blob);
        }
        rows.push([action.player.name, matchPeriodLabel(action.period), formatTime(action.eventTimeSeconds), formatTime(action.startTimeSeconds), formatTime(action.endTimeSeconds), folders.join(" | "), paths.join(" | ")]);
      }
      const csv = new Blob([toCsv(rows)], { type: "text/csv;charset=utf-8" });
      if (directory) await writeBlobToDirectory(directory, `${root}/index.csv`, csv);
      else {
        zip?.file(`${root}/index.csv`, csv);
        setExportStatus("Creating ZIP file…");
        downloadBlob(await zip!.generateAsync({ type: "blob", compression: "STORE", streamFiles: true }, (metadata) => setExportStatus(`Creating ZIP file: ${Math.round(metadata.percent)}%`)), `${root}.zip`);
      }
      setNotice(`${actions.length} clips exported successfully${directory ? ` to ${root}` : " in a ZIP file"}.`);
    } catch (error) { setNotice(error instanceof Error ? error.message : "Could not export the clips."); }
    finally { exportSession.dispose(); setExporting(false); setExportStatus(""); }
  }

  if (!match) return <Panel className="p-8 text-center text-slate-400">{notice || "Loading analysis…"}</Panel>;
  const players = match.squad.map((item) => item.player);
  const filtered = filterPlayerId === "all" ? match.playerActions : match.playerActions.filter((action) => action.playerId === filterPlayerId);
  const timelineDuration = duration || match.video?.durationSeconds || Math.max(1, ...match.playerActions.map((action) => action.endTimeSeconds));
  const currentPeriod = getMatchPeriodAtTime(match, currentTime);
  const lastAction = match.playerActions.reduce<ActionRecord | null>((latest, action) => !latest || Date.parse(action.createdAt) > Date.parse(latest.createdAt) ? action : latest, null);
  const sideStyle = sideHeight ? ({ "--analysis-side-height": `${sideHeight}px` } as CSSProperties) : undefined;

  return <div className="space-y-2 sm:space-y-3">
    <input ref={fileRef} type="file" accept="video/*" className="hidden" onChange={(event) => void chooseVideo(event.target.files?.[0])}/>
    {notice || exporting ? <div role="status" className="fixed bottom-3 right-3 z-50 flex max-w-sm gap-3 rounded-lg border border-amber-300/25 bg-pitch-950/95 px-3 py-2 text-xs text-amber-100 shadow-2xl"><span>{exporting ? exportStatus : notice}</span>{!exporting ? <button onClick={() => setNotice(null)}><X size={14}/></button> : null}</div> : null}

    <PlayerRail squad={match.squad} taggingPlayerIds={taggingPlayerIds} recentPlayerId={recentPlayerId} onTag={tagPlayer} onReorder={savePlayerLayout} videoControl={<div className="flex items-center gap-1"><Button size="icon" className="h-7 w-7" variant={uploading ? "danger" : "secondary"} title={uploading ? `Cancel upload (${Math.round(uploadProgress * 100)}%)` : "Upload new video"} aria-label={uploading ? "Cancel video upload" : "Upload new video"} onClick={() => uploading ? uploadAbort.current?.abort() : fileRef.current?.click()}>{uploading ? <Loader2 size={12} className="animate-spin"/> : <Upload size={12}/>}</Button><Button size="icon" className="h-7 w-7" variant="secondary" title="Open cloud library" aria-label="Open cloud library" disabled={uploading} onClick={() => void openCloudLibrary()}><Cloud size={12}/></Button></div>}/>
    <Panel className="flex flex-wrap items-center gap-4 px-3 py-2 text-xs text-slate-300"><Label>Export options</Label><label className="flex items-center gap-2"><input type="checkbox" checked={exportAudio} onChange={(event) => setExportAudio(event.target.checked)}/>Include sound</label><label className="flex items-center gap-2"><input type="checkbox" checked={includeScoreboard} onChange={(event) => setIncludeScoreboard(event.target.checked)}/>Include scoreboard when enabled</label></Panel>
    <div ref={videoWorkspaceRef} data-video-workspace className="grid items-start gap-2 xl:grid-cols-[minmax(0,1fr)_19rem]">
      <div ref={videoPanelRef} className="min-w-0"><VideoPanel sourceUrl={sourceUrl} videoRef={videoRef} duration={duration} currentTime={currentTime} rate={rate} playing={playing} previewEnd={previewEnd} lastAction={lastAction} match={match} currentPeriod={currentPeriod} soundEnabled={soundEnabled} scoreSaving={scoreSaving} onScoreChange={saveScore} onScoreUndo={undoScore} setDuration={setDuration} setCurrentTime={setCurrentTime} setPlaying={setPlaying} setPreviewEnd={setPreviewEnd} setRate={setRate} seekTo={seekTo} onChoose={() => fileRef.current?.click()} onDeleteLast={() => void removeLastAction(lastAction)} onSetPeriodMarker={setPeriodMarker} identificationControl={<><VideoAudioToggle soundEnabled={soundEnabled} onChange={setSoundEnabled}/><Button size="sm" variant={match.scoreboardEnabled ? "primary" : "secondary"} className="h-8 whitespace-nowrap px-2 text-[10px]" title="Configure scoreboard, badges, score and match clock" onClick={() => setShowScoreboardSettings(true)}><Settings2 size={13}/>Scoreboard {match.scoreboardEnabled ? "on" : "off"}</Button><VideoFullscreenButton targetRef={videoWorkspaceRef}/><Button size="sm" className="h-8 whitespace-nowrap px-2 text-[10px]" onClick={() => router.push(`/analysis/${matchId}/sync`)}><RefreshCw size={13}/>Sync</Button><Button size="sm" variant="primary" className="h-8 whitespace-nowrap px-2 text-[10px]" disabled={!match.playerActions.length} onClick={() => router.push(`/analysis/${matchId}/subactions`)}><Tags size={13}/>Identify subactions</Button></>} onEnded={() => { if (previewEnd === null && match.playerActions.length) setShowIdentifyPrompt(true); }}/></div>
      <RecordedOccurrences actions={filtered} players={players} sideStyle={sideStyle} filterPlayerId={filterPlayerId} exporting={exporting} onFilter={setFilterPlayerId} onPreview={preview} onEdit={(action) => router.push(`/analysis/${matchId}/subactions?action=${encodeURIComponent(action.id)}&editOccurrence=1`)} onDelete={removeAction} onExport={() => void exportActions(filtered)}/>
    </div>

    <Timeline players={players} actions={filtered} duration={timelineDuration} onSelect={preview}/>

    {showIdentifyPrompt ? <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4 backdrop-blur-sm"><Panel className="w-full max-w-md p-5"><div className="flex h-10 w-10 items-center justify-center rounded-full bg-amber-300/10 text-amber-300"><Tags size={20}/></div><h2 className="mt-4 text-lg font-bold text-white">The video has finished</h2><p className="mt-2 text-sm text-slate-400">Do you want to identify the recorded subactions now?</p><div className="mt-5 flex justify-end gap-2"><Button onClick={() => setShowIdentifyPrompt(false)}>Not now</Button><Button variant="primary" onClick={() => router.push(`/analysis/${matchId}/subactions`)}><Tags size={15}/>Identify subactions</Button></div></Panel></div> : null}
    {showCloudLibrary ? <CloudVideoLibrary assets={cloudAssets} loading={loadingCloudLibrary} error={cloudLibraryError} attachingAssetId={attachingAssetId} onRetry={() => void openCloudLibrary()} onClose={() => !attachingAssetId && setShowCloudLibrary(false)} onSelect={(asset) => void attachSelectedCloudVideo(asset)}/> : null}
    {showScoreboardSettings ? <ScoreboardSettings match={match} onSaved={(saved) => { setMatch(saved); setShowScoreboardSettings(false); }} onClose={() => setShowScoreboardSettings(false)}/> : null}
  </div>;
}

function CloudVideoLibrary({ assets, loading, error, attachingAssetId, onRetry, onClose, onSelect }: { assets: CloudVideoAsset[]; loading: boolean; error: string | null; attachingAssetId: string | null; onRetry: () => void; onClose: () => void; onSelect: (asset: CloudVideoAsset) => void }) {
  // eslint-disable-next-line react/no-unescaped-entities
  return <div className="fixed inset-0 z-[60] flex items-center justify-center bg-black/80 p-4 backdrop-blur-sm"><Panel className="flex max-h-[80dvh] w-full max-w-2xl flex-col overflow-hidden"><div className="flex items-start justify-between gap-4 border-b border-white/10 p-4"><div><div className="flex items-center gap-2 text-amber-200"><FolderOpen size={18}/><Label>This software's cloud library</Label></div><h2 className="mt-2 text-lg font-bold text-white">Choose an existing video</h2><p className="mt-1 text-xs text-slate-400">Only videos uploaded in this software for this workspace are shown. Selecting one does not upload another copy.</p></div><Button size="icon" variant="ghost" disabled={Boolean(attachingAssetId)} onClick={onClose} aria-label="Close cloud library"><X size={17}/></Button></div><div className="min-h-40 flex-1 overflow-y-auto p-3">{loading ? <div className="flex h-40 items-center justify-center gap-2 text-sm text-slate-400"><Loader2 size={18} className="animate-spin"/>Loading cloud videos…</div> : error ? <div className="flex h-40 flex-col items-center justify-center px-6 text-center"><p className="text-sm font-semibold text-red-200">Could not load the cloud library</p><p className="mt-2 max-w-lg text-xs text-red-100/70">{error}</p><Button className="mt-4" size="sm" onClick={onRetry}>Try again</Button></div> : assets.length ? <div className="space-y-2">{assets.map((asset) => <button key={asset.id} type="button" disabled={Boolean(attachingAssetId)} onClick={() => onSelect(asset)} className="flex w-full items-center gap-3 rounded-md border border-white/10 bg-white/[.035] p-3 text-left transition hover:border-amber-300/35 hover:bg-amber-300/[.06] disabled:opacity-50"><span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-md bg-amber-300/10 text-amber-200">{attachingAssetId === asset.id ? <Loader2 size={18} className="animate-spin"/> : <FileVideo size={18}/>}</span><span className="min-w-0 flex-1"><span className="block truncate text-sm font-semibold text-white">{asset.fileName}</span><span className="mt-1 block text-xs text-slate-500">{formatFileSize(Number(asset.fileSize))} · {formatTime(asset.durationSeconds)}{asset.uploadedAt ? ` · ${new Date(asset.uploadedAt).toLocaleDateString()}` : ""}</span></span><span className="text-xs font-semibold text-amber-200">Use video</span></button>)}</div> : <div className="flex h-40 flex-col items-center justify-center text-center"><Cloud size={30} className="text-slate-600"/><p className="mt-3 text-sm font-medium text-slate-300">No videos in this software yet</p><p className="mt-1 text-xs text-slate-500">Use Upload new to add the first video to this workspace.</p></div>}</div></Panel></div>;
}

function formatFileSize(bytes: number) {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 B";
  const units = ["B", "KB", "MB", "GB", "TB"];
  const index = Math.min(units.length - 1, Math.floor(Math.log(bytes) / Math.log(1024)));
  return `${(bytes / 1024 ** index).toFixed(index >= 3 ? 1 : 0)} ${units[index]}`;
}

type LineupGroup = PlayerPositionGroup | "substitutes";
type PlayerLayout = Array<{ playerId: string; group: LineupGroup }>;

const playerGroups: Array<{ key: LineupGroup; label: string; color: string; surface: string }> = [
  { key: "goalkeepers", label: "Goalkeepers", color: "#a78bfa", surface: "rgba(167,139,250,.12)" },
  { key: "defenders", label: "Defenders", color: "#60a5fa", surface: "rgba(96,165,250,.12)" },
  { key: "midfielders", label: "Midfielders", color: "#34d399", surface: "rgba(52,211,153,.12)" },
  { key: "forwards", label: "Forwards", color: "#fb7185", surface: "rgba(251,113,133,.12)" },
  { key: "substitutes", label: "Substitutes", color: "#b7791f", surface: "rgba(183,121,31,.14)" },
];

function PlayerRail({ squad, taggingPlayerIds, recentPlayerId, onTag, onReorder, videoControl }: { squad: MatchDetail["squad"]; taggingPlayerIds: string[]; recentPlayerId: string | null; onTag: (player: PlayerRecord) => void; onReorder: (layout: PlayerLayout) => void; videoControl: React.ReactNode }) {
  const [draggingId, setDraggingId] = useState<string | null>(null);
  const [dropGroup, setDropGroup] = useState<LineupGroup | null>(null);
  const suppressClick = useRef(false);
  const layout: PlayerLayout = squad.map((item, index) => ({ playerId: item.playerId, group: item.lineupGroup || (index >= 11 ? "substitutes" : playerPositionGroup(item.player)) }));
  const playerById = new Map(squad.map((item) => [item.playerId, item.player]));

  function finishDrag() {
    setDropGroup(null);
    setDraggingId(null);
    window.setTimeout(() => { suppressClick.current = false; }, 100);
  }

  function movePlayer(group: LineupGroup, beforePlayerId?: string) {
    if (!draggingId) return;
    if (beforePlayerId === draggingId) { finishDrag(); return; }
    const buckets = new Map<LineupGroup, PlayerLayout>(playerGroups.map((item) => [item.key, []]));
    const dragged = layout.find((item) => item.playerId === draggingId);
    if (!dragged) { finishDrag(); return; }
    layout.filter((item) => item.playerId !== draggingId).forEach((item) => buckets.get(item.group)?.push(item));
    const target = buckets.get(group)!;
    const insertAt = beforePlayerId ? target.findIndex((item) => item.playerId === beforePlayerId) : -1;
    target.splice(insertAt < 0 ? target.length : insertAt, 0, { playerId: draggingId, group });
    finishDrag();
    onReorder(playerGroups.flatMap((item) => buckets.get(item.key) || []));
  }
  const grouped = new Map<LineupGroup, PlayerRecord[]>(playerGroups.map((group) => [group.key, []]));
  layout.forEach((item) => { const player = playerById.get(item.playerId); if (player) grouped.get(item.group)?.push(player); });

  return <Panel className="flex min-w-0 items-stretch overflow-hidden">
    <div className="flex shrink-0 flex-col justify-center border-r border-white/10 px-2.5 py-2">
      <Link href="/" className="inline-flex h-7 items-center gap-1 rounded-md px-1.5 text-[10px] font-semibold text-slate-400 hover:bg-white/[.06] hover:text-white"><ArrowLeft size={11}/>Matches</Link>
      <p className="mt-0.5 whitespace-nowrap px-1.5 text-[8px] text-slate-600">Click · drag to reorder</p>
    </div>
    <div className="flex min-w-0 flex-1 items-stretch overflow-x-auto px-1 py-1.5">
      {playerGroups.map((group, groupIndex) => <div key={group.key} className="flex shrink-0 items-center">
        <div className={`rounded-md px-1.5 py-0.5 transition ${dropGroup === group.key ? "ring-1 ring-white/30" : ""}`} style={dropGroup === group.key ? { backgroundColor: group.surface } : undefined} onDragOver={(event) => { event.preventDefault(); event.dataTransfer.dropEffect = "move"; setDropGroup(group.key); }} onDrop={(event) => { event.preventDefault(); movePlayer(group.key); }}>
          <p className="mb-1 text-[8px] font-bold uppercase tracking-[.14em]" style={{ color: group.color }}>{group.label}</p>
          <div className="flex min-h-16 min-w-12 gap-1.5">{grouped.get(group.key)?.length ? grouped.get(group.key)?.map((player) => <button key={player.id} data-player-id={player.id} draggable type="button" title={`${player.shirtNumber ? `${player.shirtNumber} · ` : ""}${player.name} · ${playerPositionLabel(player.position)} · Click to record · Drag to move`} onDragStart={(event) => { event.dataTransfer.effectAllowed = "move"; setDraggingId(player.id); suppressClick.current = true; }} onDragOver={(event) => { event.preventDefault(); event.stopPropagation(); setDropGroup(group.key); }} onDrop={(event) => { event.preventDefault(); event.stopPropagation(); movePlayer(group.key, player.id); }} onDragEnd={finishDrag} onClick={() => { if (!suppressClick.current) void onTag(player); }} className={`group relative flex h-16 w-16 shrink-0 cursor-grab items-center justify-center overflow-hidden rounded-md border bg-cover bg-center transition active:cursor-grabbing ${draggingId === player.id ? "opacity-40" : ""} ${recentPlayerId === player.id ? "ring-2 ring-emerald-300/60" : "hover:brightness-125"}`} style={{ borderColor: recentPlayerId === player.id ? "#6ee7b7" : `${group.color}80`, backgroundColor: group.surface, ...(player.photoUrl ? { backgroundImage: `url(${player.photoUrl})` } : {}) }}>{!player.photoUrl ? <UserRound size={24} style={{ color: group.color }}/> : null}<GripVertical size={10} className="absolute right-0 top-0 rounded-bl bg-black/70 text-white/80"/>{taggingPlayerIds.includes(player.id) ? <span className="absolute inset-0 flex items-center justify-center bg-black/60"><Loader2 size={17} className="animate-spin text-amber-200"/></span> : null}</button>) : <span className="pointer-events-none flex h-16 w-12 items-center justify-center rounded border border-dashed text-[8px]" style={{ borderColor: `${group.color}45`, color: `${group.color}90` }}>Drop</span>}</div>
        </div>
        {groupIndex < playerGroups.length - 1 ? <span className="h-[70%] w-px shrink-0" style={{ backgroundColor: `${group.color}80` }}/>: null}
      </div>)}
    </div>
    <div className="flex shrink-0 items-center border-l border-white/10 px-2">{videoControl}</div>
  </Panel>;
}

const periodStyles = [
  { short: "1H Start", color: "#22d3ee" },
  { short: "1H End", color: "#60a5fa" },
  { short: "2H Start", color: "#34d399" },
  { short: "2H End", color: "#a78bfa" },
];

function VideoPanel({ sourceUrl, videoRef, duration, currentTime, rate, playing, previewEnd, lastAction, match, currentPeriod, soundEnabled, scoreSaving, onScoreChange, onScoreUndo, setDuration, setCurrentTime, setPlaying, setPreviewEnd, setRate, seekTo, onChoose, onDeleteLast, onSetPeriodMarker, identificationControl, onEnded }: { sourceUrl: string | null; videoRef: RefObject<HTMLVideoElement | null>; duration: number; currentTime: number; rate: number; playing: boolean; previewEnd: number | null; lastAction: ActionRecord | null; match: MatchDetail; currentPeriod: number | null; soundEnabled: boolean; scoreSaving: boolean; onScoreChange: (score: BroadcastState) => void; onScoreUndo: () => void; setDuration: (value: number) => void; setCurrentTime: (value: number) => void; setPlaying: (value: boolean) => void; setPreviewEnd: (value: number | null) => void; setRate: (value: number) => void; seekTo: (value: number) => void; onChoose: () => void; onDeleteLast: () => void; onSetPeriodMarker: (key: PeriodMarkerKey) => void; identificationControl: React.ReactNode; onEnded: () => void }) {
  useEffect(() => { if (videoRef.current) videoRef.current.muted = !soundEnabled; }, [soundEnabled, sourceUrl, videoRef]);
  return <Panel className="relative flex min-h-0 flex-col overflow-hidden md:h-[calc(100dvh-10rem)]">
    <BroadcastScoreboard match={match} currentTime={currentTime} editable saving={scoreSaving} onChange={onScoreChange} onUndo={onScoreUndo}/>
    <div className="relative aspect-video min-h-0 bg-black md:flex-1 md:aspect-auto">{sourceUrl ? <video ref={videoRef} src={sourceUrl} crossOrigin="anonymous" className="h-full w-full object-contain" playsInline onLoadedMetadata={(event) => { setDuration(event.currentTarget.duration); event.currentTarget.playbackRate = rate; }} onTimeUpdate={(event) => { setCurrentTime(event.currentTarget.currentTime); if (previewEnd !== null && event.currentTarget.currentTime >= previewEnd - .04) { event.currentTarget.pause(); event.currentTarget.currentTime = previewEnd; setPreviewEnd(null); } }} onPlay={() => setPlaying(true)} onPause={() => setPlaying(false)} onEnded={onEnded}/> : <button onClick={onChoose} className="flex h-full w-full flex-col items-center justify-center p-6 text-center"><FileVideo size={38} className="text-amber-300"/><h2 className="mt-3 text-sm font-bold text-white">Upload the match video</h2><p className="mt-1 text-xs text-slate-500">It will be stored privately in Cloudflare R2.</p></button>}</div>
    <div className="shrink-0 border-t border-white/10 bg-pitch-950/95 p-2">
      <input aria-label="Video position" type="range" min={0} max={duration || 0} step={.1} value={Math.min(currentTime, duration || 0)} disabled={!sourceUrl} onChange={(event) => seekTo(Number(event.target.value))} className="w-full accent-amber-300"/>
      <div className="mt-1.5 flex items-center gap-2">
        <div className="min-w-0 flex-1 overflow-x-auto"><div className="flex min-w-max items-center gap-1">
          <Button size="icon" className="h-8 w-8" disabled={!sourceUrl} onClick={() => seekTo(currentTime - 5)}><ChevronLeft size={15}/></Button>
          <Button size="icon" className="h-8 w-8" variant="primary" disabled={!sourceUrl} onClick={() => { const video = videoRef.current; if (video?.paused) void video.play(); else video?.pause(); }}>{playing ? <Pause size={15}/> : <Play size={15}/>}</Button>
          <Button size="icon" className="h-8 w-8" disabled={!sourceUrl} onClick={() => seekTo(currentTime + 5)}><ChevronRight size={15}/></Button>
          <div className="flex overflow-hidden rounded-md border border-white/10">{[.5, 1, 2, 4].map((value) => <button key={value} type="button" onClick={() => { setRate(value); if (videoRef.current) videoRef.current.playbackRate = value; }} className={`h-8 px-2 text-[10px] ${rate === value ? "bg-amber-300 text-slate-950" : "bg-white/[.04] text-slate-300"}`}>{value}×</button>)}</div>
          <Button size="icon" variant="danger" className="h-8 w-8" disabled={!lastAction} title={lastAction ? `Delete last occurrence: ${lastAction.player.name} at ${formatTime(lastAction.eventTimeSeconds)}` : "No occurrence to delete"} aria-label="Delete last recorded occurrence" onClick={onDeleteLast}><Trash2 size={14}/></Button>
          <div className="ml-1 flex items-center gap-1 border-l border-white/10 pl-2" aria-label="Match period markers">
            {periodMarkers.map(([key, label], index) => {
              const seconds = match[key];
              const style = periodStyles[index];
              const period = index < 2 ? 1 : 2;
              return <div key={key} className="flex overflow-hidden rounded-md border" style={{ borderColor: `${style.color}${currentPeriod === period ? "cc" : "55"}` }}>
                <button type="button" disabled={!sourceUrl} title={seconds === null ? `${label}: save the current video time` : `${label}: go to ${formatTime(seconds)}`} onClick={() => seconds === null ? void onSetPeriodMarker(key) : seekTo(seconds)} className="flex h-8 min-w-[3.6rem] flex-col items-center justify-center px-1.5 leading-none disabled:opacity-40" style={{ backgroundColor: `${style.color}${currentPeriod === period ? "20" : "0c"}` }}><span className="text-[7px] font-bold uppercase tracking-wide" style={{ color: style.color }}>{style.short}</span><span className="mt-0.5 font-mono text-[8px] text-slate-300">{seconds === null ? "Set" : formatTime(seconds)}</span></button>
                {seconds !== null ? <button type="button" disabled={!sourceUrl} aria-label={`Replace ${label} with the current video time`} title={`Replace ${label} with the current video time`} onClick={() => void onSetPeriodMarker(key)} className="flex h-8 w-5 items-center justify-center border-l text-slate-500 hover:text-white" style={{ borderColor: `${style.color}45` }}><Clock3 size={9}/></button> : null}
              </div>;
            })}
          </div>
        </div></div>
        <div className="flex shrink-0 items-center gap-2"><span className="hidden items-center gap-1 font-mono text-xs text-white sm:inline-flex"><Clock3 size={13} className="text-amber-300"/>{formatTime(currentTime)} / {formatTime(duration)}</span>{identificationControl}</div>
      </div>
    </div>
  </Panel>;
}

function RecordedOccurrences({ actions, players, sideStyle, filterPlayerId, exporting, onFilter, onPreview, onEdit, onDelete, onExport }: { actions: ActionRecord[]; players: PlayerRecord[]; sideStyle?: CSSProperties; filterPlayerId: string; exporting: boolean; onFilter: (id: string) => void; onPreview: (action: ActionRecord) => void; onEdit: (action: ActionRecord) => void; onDelete: (action: ActionRecord) => void; onExport: () => void }) {
  return <Panel style={sideStyle} className="flex min-h-0 flex-col overflow-hidden xl:h-[var(--analysis-side-height)]"><div className="shrink-0 border-b border-white/10 p-2"><div className="flex items-center justify-between gap-2"><div><Label>Recorded actions</Label><p className="text-[10px] text-slate-500">{actions.length} occurrences</p></div><select aria-label="Filter by player" value={filterPlayerId} onChange={(event) => onFilter(event.target.value)} className="min-w-0 max-w-28 rounded-md border border-white/10 bg-pitch-900 p-1.5 text-[10px]"><option value="all">All</option>{players.map((player) => <option key={player.id} value={player.id}>{player.name}</option>)}</select></div><Button size="sm" className="mt-2 h-7 w-full text-[10px]" disabled={!actions.length || exporting} onClick={onExport}>{exporting ? <Loader2 size={12} className="animate-spin"/> : <Archive size={12}/>}Export {filterPlayerId === "all" ? "all clips" : "player clips"}</Button></div><div className="min-h-0 flex-1 overflow-y-auto">{actions.length ? actions.map((action, index) => { const first = action.subActions[0]; const type = first ? actionTypeByKey.get(first.actionKey) : null; const color = actionResultColor(first?.outcome || type?.outcome); const outcome = first?.outcome || type?.outcome || "neutral"; return <div key={action.id} className="flex h-10 items-center gap-1.5 border-b border-white/[.06] px-2" title={action.subActions.map((item) => item.actionName).join(" · ") || "Unclassified moment"}><button onClick={() => onPreview(action)} className="flex min-w-0 flex-1 items-center gap-1.5 text-left"><span className="w-4 shrink-0 text-right font-mono text-[9px] text-slate-600">{index + 1}</span><span className="h-2 w-2 shrink-0 rounded-full" style={{ backgroundColor: color }}/><span className="min-w-0 flex-1 truncate text-[10px] font-semibold text-white">{action.player.name}</span><span className="shrink-0 font-mono text-[9px] text-slate-500">{formatTime(action.startTimeSeconds)}–{formatTime(action.endTimeSeconds)}</span><Badge className="shrink-0 px-1 py-0 text-[8px]">{action.subActions.length}</Badge><span className="sr-only">{outcome}</span></button><button type="button" aria-label={`Edit clip ${index + 1}`} title="Edit clip" onClick={() => onEdit(action)} className="p-1 text-slate-500 hover:text-amber-200"><Pencil size={11}/></button><button type="button" aria-label={`Delete clip ${index + 1}`} title="Delete clip" onClick={() => void onDelete(action)} className="p-1 text-slate-600 hover:text-red-300"><Trash2 size={11}/></button></div>; }) : <p className="p-4 text-center text-xs text-slate-500">No occurrences yet.</p>}</div></Panel>;
}

function Timeline({ players, actions, duration, onSelect }: { players: PlayerRecord[]; actions: ActionRecord[]; duration: number; onSelect: (action: ActionRecord) => void }) {
  const visible = players.filter((player) => actions.some((action) => action.playerId === player.id));
  return <Panel className="p-2"><div className="flex items-center justify-between"><div><Label>Timeline</Label><span className="ml-2 text-[10px] text-slate-500">One row per player</span></div><span className="text-[10px] text-slate-500">−4s / +6s</span></div><div className="mt-2 overflow-x-auto"><div className="min-w-[620px] overflow-hidden rounded-md border border-white/10">{visible.length ? visible.map((player) => <div key={player.id} className="grid grid-cols-[8rem_minmax(0,1fr)] border-b border-white/[.07] last:border-0"><div className="truncate border-r border-white/[.07] px-2 py-1.5 text-[10px] text-slate-300">{player.name}</div><div className="relative min-h-7 bg-black/20">{actions.filter((action) => action.playerId === player.id).map((action) => { const left = Math.max(0, (action.startTimeSeconds / duration) * 100); const width = Math.max(.6, ((action.endTimeSeconds - action.startTimeSeconds) / duration) * 100); const first = action.subActions[0]; const type = first ? actionTypeByKey.get(first.actionKey) : null; const color = actionResultColor(first?.outcome || type?.outcome); return <button key={action.id} title={`${action.subActions.map((item) => item.actionName).join(", ") || "Unclassified"} · ${formatTime(action.eventTimeSeconds)}`} onClick={() => onSelect(action)} className="absolute top-1/2 h-3 -translate-y-1/2 rounded-full border border-white/25 hover:h-5" style={{ left: `${left}%`, width: `${width}%`, backgroundColor: color }}/>; })}</div></div>) : <p className="p-3 text-xs text-slate-500">No occurrences yet.</p>}</div></div></Panel>;
}
