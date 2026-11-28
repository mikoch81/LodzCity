"use client";

// Room chat and voice for online games. Both ride on a Supabase Realtime channel (broadcast + presence),
// so they need no tables, no SQL and no paid service. Voice is browser-to-browser WebRTC (a mesh, fine for 4 players);
// the channel only carries the connection setup. Nothing is stored on a server: a refresh keeps the chat via sessionStorage.
import type { RealtimeChannel } from "@supabase/supabase-js";
import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { PLAYER_COLORS } from "../../Game";
import tk from "./Talk.module.css";
import { cleanMsg, MAX_LEN, type Msg } from "./chat";
import { sb } from "./supabase";

type Peer = { key: string; name: string; seat: number; voice: boolean };
type Signal = { from: string; to: string; sdp?: RTCSessionDescriptionInit; ice?: RTCIceCandidateInit };
type Conn = "łączenie" | "połączono" | "brak połączenia";

const KEEP = 60;
export const QUICK = ["Dobry ruch!", "Ech, pech…", "Brawo!", "Szybciej, panie fabrykancie!", "Dziękuję za grę!"];

// Free public STUN finds a direct route between most home networks. Some mobile or office networks need a TURN relay:
// set NEXT_PUBLIC_TURN_URL (comma-separated urls), NEXT_PUBLIC_TURN_USER and NEXT_PUBLIC_TURN_PASS to add one.
const TURN = process.env.NEXT_PUBLIC_TURN_URL;
const ICE: RTCIceServer[] = [
  { urls: ["stun:stun.l.google.com:19302", "stun:stun.cloudflare.com:3478"] },
  ...(TURN ? [{ urls: TURN.split(","), username: process.env.NEXT_PUBLIC_TURN_USER, credential: process.env.NEXT_PUBLIC_TURN_PASS }] : []),
];

/** `room` empty = not seated in this game (yet): no connection. */
export function useTalk(room: string, name: string, seat: number) {
  const me = useMemo(() => crypto.randomUUID(), []);
  const store = `fabrykant-czat:${room}`;
  const [msgs, setMsgs] = useState<Msg[]>([]);
  const [peers, setPeers] = useState<Peer[]>([]);
  const [voice, setVoice] = useState(false);
  const [muted, setMuted] = useState(false);
  const [voiceErr, setVoiceErr] = useState("");
  const [streams, setStreams] = useState<Record<string, MediaStream>>({});
  const [conn, setConn] = useState<Record<string, Conn>>({});
  const ch = useRef<RealtimeChannel | null>(null);
  const local = useRef<MediaStream | null>(null);
  const pcs = useRef(new Map<string, { pc: RTCPeerConnection; queue: RTCIceCandidateInit[] }>());
  const self = useRef({ name, seat, voice });
  self.current = { name, seat, voice };

  const add = useCallback((m: Msg) => setMsgs((old) => (old.some((o) => o.id === m.id) ? old : [...old, m].slice(-KEEP))), []);

  useEffect(() => {
    try { setMsgs(JSON.parse(sessionStorage.getItem(store) ?? "[]").map(cleanMsg).filter(Boolean)); } catch {}
  }, [store]);
  useEffect(() => {
    try { sessionStorage.setItem(store, JSON.stringify(msgs)); } catch {}
  }, [store, msgs]);

  const drop = useCallback((key: string) => {
    pcs.current.get(key)?.pc.close();
    pcs.current.delete(key);
    const without = <T,>(o: Record<string, T>) => { const { [key]: _gone, ...rest } = o; void _gone; return rest; };
    setStreams(without);
    setConn(without);
  }, []);

  const send = (s: Omit<Signal, "from">) => void ch.current?.send({ type: "broadcast", event: "rtc", payload: { ...s, from: me } });

  const peer = (key: string) => {
    const have = pcs.current.get(key);
    if (have) return have;
    const pc = new RTCPeerConnection({ iceServers: ICE });
    const entry = { pc, queue: [] as RTCIceCandidateInit[] };
    pcs.current.set(key, entry);
    local.current?.getTracks().forEach((t) => pc.addTrack(t, local.current!));
    pc.onicecandidate = (e) => e.candidate && send({ to: key, ice: e.candidate.toJSON() });
    pc.ontrack = (e) => setStreams((o) => ({ ...o, [key]: e.streams[0] ?? new MediaStream([e.track]) }));
    pc.onconnectionstatechange = () => {
      const st = pc.connectionState;
      setConn((o) => ({ ...o, [key]: st === "connected" ? "połączono" : st === "failed" ? "brak połączenia" : "łączenie" }));
    };
    setConn((o) => ({ ...o, [key]: "łączenie" }));
    return entry;
  };
  const peerRef = useRef(peer);
  peerRef.current = peer;

  const flush = async (e: { pc: RTCPeerConnection; queue: RTCIceCandidateInit[] }) => {
    for (const c of e.queue.splice(0)) await e.pc.addIceCandidate(c).catch(() => {});
  };

  const onSignal = async (s: Signal) => {
    if (s.to !== me || !self.current.voice || !local.current) return;
    try {
      if (s.sdp?.type === "offer") {
        const e = peerRef.current(s.from);
        await e.pc.setRemoteDescription(s.sdp);
        await e.pc.setLocalDescription(await e.pc.createAnswer());
        send({ to: s.from, sdp: e.pc.localDescription!.toJSON() });
        await flush(e);
      } else if (s.sdp?.type === "answer") {
        const e = pcs.current.get(s.from);
        if (e && e.pc.signalingState === "have-local-offer") {
          await e.pc.setRemoteDescription(s.sdp);
          await flush(e);
        }
      } else if (s.ice) {
        const e = pcs.current.get(s.from);
        if (!e) return;
        if (e.pc.remoteDescription) await e.pc.addIceCandidate(s.ice).catch(() => {});
        else e.queue.push(s.ice);
      }
    } catch {
      setConn((o) => ({ ...o, [s.from]: "brak połączenia" }));
    }
  };
  const signalRef = useRef(onSignal);
  signalRef.current = onSignal;

  // the room channel: chat messages, voice signalling and who is here (presence)
  useEffect(() => {
    if (!sb || !room) return;
    const c = sb.channel(`room-${room}`, { config: { presence: { key: me }, broadcast: { self: false } } });
    c.on("broadcast", { event: "chat" }, ({ payload }) => { const m = cleanMsg(payload); if (m) add(m); })
      .on("broadcast", { event: "rtc" }, ({ payload }) => void signalRef.current(payload as Signal))
      .on("presence", { event: "sync" }, () => {
        const st = c.presenceState<{ name: string; seat: number; voice: boolean }>();
        setPeers(Object.entries(st).filter(([k]) => k !== me).map(([key, [p]]) => ({ key, name: String(p.name).slice(0, 24), seat: p.seat, voice: !!p.voice })));
      })
      .subscribe((status) => { if (status === "SUBSCRIBED") void c.track(self.current); });
    ch.current = c;
    return () => {
      ch.current = null;
      void sb!.removeChannel(c);
    };
  }, [room, me, add]);

  // tell the others when my name or voice state changes
  useEffect(() => { void ch.current?.track({ name, seat, voice }); }, [name, seat, voice]);

  // connect to everyone in voice, drop who left; the smaller id makes the offer so two peers never both offer
  useEffect(() => {
    const want = new Set(voice ? peers.filter((p) => p.voice).map((p) => p.key) : []);
    for (const key of [...pcs.current.keys()]) if (!want.has(key)) drop(key);
    for (const key of want) {
      if (pcs.current.has(key) || me > key) continue;
      const { pc } = peerRef.current(key);
      pc.createOffer()
        .then((o) => pc.setLocalDescription(o))
        .then(() => send({ to: key, sdp: pc.localDescription!.toJSON() }))
        .catch(() => setConn((o) => ({ ...o, [key]: "brak połączenia" })));
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [voice, peers, me, drop]);

  const leave = useCallback(() => {
    for (const key of [...pcs.current.keys()]) drop(key);
    local.current?.getTracks().forEach((t) => t.stop());
    local.current = null;
    setVoice(false);
    setMuted(false);
  }, [drop]);
  useEffect(() => leave, [leave]);

  const join = async () => {
    setVoiceErr("");
    try {
      local.current = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } });
      setVoice(true);
    } catch {
      setVoiceErr("Brak dostępu do mikrofonu. Zezwól na mikrofon w przeglądarce i spróbuj jeszcze raz.");
    }
  };

  const toggleMute = () => {
    const on = !muted;
    local.current?.getAudioTracks().forEach((t) => (t.enabled = !on));
    setMuted(on);
  };

  const say = (text: string) => {
    const m = cleanMsg({ id: crypto.randomUUID(), seat, name, text, at: Date.now() });
    if (!m || !ch.current) return;
    add(m);
    void ch.current.send({ type: "broadcast", event: "chat", payload: m });
  };

  if (!sb || !room) return null;
  const canVoice = typeof navigator !== "undefined" && !!navigator.mediaDevices?.getUserMedia;
  return { msgs, peers, say, voice, canVoice, join, leave, muted, toggleMute, voiceErr, streams, conn };
}

export type Talk = NonNullable<ReturnType<typeof useTalk>>;

/** Number of messages from others since the panel was last open. */
function useUnread(t: Talk, open: boolean, name: string) {
  const [seen, setSeen] = useState(t.msgs.length);
  useEffect(() => { if (open) setSeen(t.msgs.length); }, [open, t.msgs.length]);
  return open ? 0 : t.msgs.slice(seen).filter((m) => m.name !== name).length;
}

/** The two buttons for the game's top menu: chat (with unread count) and voice on/off. */
export function TalkKnobs({ t, open, setOpen, knob, name }: { t: Talk; open: boolean; setOpen: (o: boolean) => void; knob: string; name: string }) {
  const unread = useUnread(t, open, name);
  const last = t.msgs.at(-1);
  // the newest message from someone else pops up for a few seconds while the chat is closed
  const [pop, setPop] = useState<Msg | null>(null);
  useEffect(() => {
    if (!last || open || last.name === name || Date.now() - last.at > 10000) return;
    setPop(last);
    const h = setTimeout(() => setPop(null), 5000);
    return () => clearTimeout(h);
  }, [last, open, name]);
  return (
    <>
      <button type="button" className={`${knob} ${tk.badged}`} onClick={() => setOpen(!open)} aria-expanded={open} aria-label="Czat" data-tip="Czat i rozmowa">
        ✉{unread > 0 && <span className={tk.badge}>{unread > 9 ? "9+" : unread}</span>}
      </button>
      {t.canVoice && (
        <button
          type="button" className={`${knob} ${t.voice ? tk.live : ""}`}
          onClick={() => (t.voice ? t.toggleMute() : void t.join())}
          aria-pressed={t.voice && !t.muted} aria-label="Mikrofon"
          data-tip={!t.voice ? "Dołącz do rozmowy głosowej" : t.muted ? "Mikrofon wyciszony – kliknij, by mówić" : "Mówisz – kliknij, by wyciszyć"}
        >
          {t.voice && t.muted ? "∅" : "☏"}
        </button>
      )}
      {pop && !open && (
        <button type="button" className={tk.pop} onClick={() => setOpen(true)}>
          <b style={{ color: PLAYER_COLORS[pop.seat] }}>{pop.name}:</b> {pop.text}
        </button>
      )}
      <Speakers t={t} />
    </>
  );
}

/** Plays the other players' voices. Kept outside the panel so closing the chat doesn't cut the sound. */
function Speakers({ t }: { t: Talk }) {
  return <>{Object.entries(t.streams).map(([k, s]) => <Audio key={k} stream={s} />)}</>;
}
function Audio({ stream }: { stream: MediaStream }) {
  const ref = useRef<HTMLAudioElement>(null);
  useEffect(() => { if (ref.current) ref.current.srcObject = stream; }, [stream]);
  return <audio ref={ref} autoPlay hidden />;
}

/** Chat history, quick phrases, message box and the voice controls. `inline` = part of the lobby page, otherwise a floating panel. */
export function TalkPanel({ t, name, seat, onClose, inline, withSpeakers }: { t: Talk; name: string; seat: number; onClose?: () => void; inline?: boolean; withSpeakers?: boolean }) {
  const [text, setText] = useState("");
  const list = useRef<HTMLOListElement>(null);
  useEffect(() => { list.current?.scrollTo({ top: list.current.scrollHeight }); }, [t.msgs.length]);
  const submit = (e: FormEvent) => {
    e.preventDefault();
    t.say(text);
    setText("");
  };
  const inVoice = t.peers.filter((p) => p.voice);
  return (
    <section className={`${tk.panel} ${inline ? tk.inline : ""}`} aria-label="Czat">
      {onClose && <button type="button" className={tk.close} onClick={onClose} aria-label="Zamknij">×</button>}
      <h2>Rozmowa</h2>
      <p className={tk.here}>
        W pokoju: <b>{name}</b>{t.peers.filter((p, i, a) => p.seat !== seat && a.findIndex((q) => q.seat === p.seat) === i).map((p) => <span key={p.key}>, <b style={{ color: PLAYER_COLORS[p.seat] }}>{p.name}</b></span>)}
      </p>

      {t.canVoice && (
        <div className={tk.voice}>
          {t.voice ? (
            <>
              <button type="button" onClick={t.toggleMute} aria-pressed={!t.muted}>{t.muted ? "Włącz mikrofon" : "Wycisz"}</button>
              <button type="button" onClick={t.leave}>Rozłącz</button>
            </>
          ) : (
            <button type="button" onClick={() => void t.join()}>☏ Dołącz do rozmowy głosowej</button>
          )}
          {(t.voice || inVoice.length > 0) && (
            <ul className={tk.voices}>
              {t.voice && <li>{name} <small>{t.muted ? "wyciszony" : "mówi"}</small></li>}
              {inVoice.map((p) => (
                <li key={p.key}>
                  {p.name} <small className={t.conn[p.key] === "brak połączenia" ? tk.bad : ""}>{t.voice ? (t.conn[p.key] ?? "łączenie") : "w rozmowie"}</small>
                </li>
              ))}
            </ul>
          )}
          {Object.values(t.conn).includes("brak połączenia") && (
            <p className={tk.bad}>Nie udało się połączyć głosu – sieć (np. komórkowa lub firmowa) blokuje bezpośrednie połączenie. Czat działa dalej.</p>
          )}
          {t.voiceErr && <p className={tk.bad} role="alert">{t.voiceErr}</p>}
        </div>
      )}

      <ol className={tk.msgs} ref={list} aria-live="polite">
        {t.msgs.length === 0 && <li className={tk.empty}>Napisz coś do pozostałych graczy.</li>}
        {t.msgs.map((m) => (
          <li key={m.id} className={m.name === name ? tk.mine : ""}>
            <b style={{ color: PLAYER_COLORS[m.seat] }}>{m.name}</b>
            <time>{new Date(m.at).toLocaleTimeString("pl-PL", { hour: "2-digit", minute: "2-digit" })}</time>
            <span>{m.text}</span>
          </li>
        ))}
      </ol>
      <div className={tk.quick}>
        {QUICK.map((q) => <button key={q} type="button" onClick={() => t.say(q)}>{q}</button>)}
      </div>
      <form className={tk.form} onSubmit={submit}>
        <input value={text} onChange={(e) => setText(e.target.value)} maxLength={MAX_LEN} placeholder="Wiadomość…" aria-label="Wiadomość" />
        <button type="submit" disabled={!text.trim()}>Wyślij</button>
      </form>
      {withSpeakers && <Speakers t={t} />}
    </section>
  );
}
