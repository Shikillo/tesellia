// Audio/video player for media cards: remembers the position, ±10 s, speed. Audio has no player UI of its
// own: just a spectrum of bars (like the terminal visualizer CAVA), and all controls on one line.
import { forwardRef, useEffect, useImperativeHandle, useRef, useState } from 'react';
import { Cava } from './Cava';
import type { Card } from '../tesellia';
import { fileUrl } from '../files';

export interface MediaPlayerHandle {
  seek(seconds: number, play?: boolean): void;
  currentTime(): number;
}

const SPEEDS = [0.75, 1, 1.25, 1.5, 1.75, 2];

export function formatTime(t: number): string {
  const s = Math.max(0, Math.floor(t));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = String(s % 60).padStart(2, '0');
  return h ? `${h}:${String(m).padStart(2, '0')}:${sec}` : `${m}:${sec}`;
}

interface Props {
  card: Card;
  onTimestamp?(seconds: number): void;
  /** Playback position updates (a few times a second while playing, and after seeking). */
  onTime?(seconds: number): void;
}

export const MediaPlayer = forwardRef<MediaPlayerHandle, Props>(function MediaPlayer({ card, onTimestamp, onTime }, ref) {
  const mediaRef = useRef<HTMLVideoElement & HTMLAudioElement>(null);
  const [speed, setSpeed] = useState(1);
  const [playing, setPlaying] = useState(false);
  const [time, setTime] = useState(card.mediaPosition ?? 0);
  const [duration, setDuration] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const lastSaved = useRef(card.mediaPosition ?? 0);

  useImperativeHandle(ref, () => ({
    seek(seconds, play = true) {
      const m = mediaRef.current;
      if (!m) return;
      m.currentTime = seconds;
      if (play) void m.play().catch(() => {});
    },
    currentTime: () => mediaRef.current?.currentTime ?? 0,
  }));

  const save = () => {
    const m = mediaRef.current;
    if (!m || !Number.isFinite(m.currentTime) || Math.abs(m.currentTime - lastSaved.current) < 1) return;
    lastSaved.current = m.currentTime;
    window.tesellia.cards.setMediaPosition(card.id, m.currentTime).catch(() => {});
  };

  // Save periodically while playing and when leaving.
  useEffect(() => {
    const t = setInterval(save, 5000);
    return () => {
      clearInterval(t);
      save();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [card.id]);

  useEffect(() => {
    if (mediaRef.current) mediaRef.current.playbackRate = speed;
  }, [speed]);

  const isVideo = card.kind === 'video';
  const common = {
    ref: mediaRef,
    src: card.fileId ? fileUrl(card.fileId) : undefined,
    controls: card.kind === 'video',
    crossOrigin: 'anonymous' as const, // lets the spectrum read the sound (the file protocol allows it)
    preload: 'metadata' as const,
    onLoadedMetadata: () => {
      const m = mediaRef.current!;
      const pos = card.mediaPosition ?? 0;
      if (pos > 0 && pos < m.duration - 1) m.currentTime = pos;
      m.playbackRate = speed;
      setDuration(m.duration || 0);
      setTime(m.currentTime);
    },
    onPlay: () => setPlaying(true),
    onEnded: () => setPlaying(false),
    onPause: () => {
      setPlaying(false);
      save();
    },
    onTimeUpdate: () => {
      setTime(mediaRef.current?.currentTime ?? 0);
      onTime?.(mediaRef.current?.currentTime ?? 0);
    },
    onSeeked: () => {
      setTime(mediaRef.current?.currentTime ?? 0);
      onTime?.(mediaRef.current?.currentTime ?? 0);
    },
    onError: () => setError('This file could not be played (unsupported format or codec).'),
  };

  const toggle = () => {
    const m = mediaRef.current;
    if (!m) return;
    if (m.paused) void m.play().catch(() => {});
    else m.pause();
  };
  const seekTo = (ratio: number) => {
    const m = mediaRef.current;
    if (m && m.duration) m.currentTime = ratio * m.duration;
  };

  const skip = (d: number) => {
    const m = mediaRef.current;
    if (m) m.currentTime = Math.max(0, Math.min(m.duration || Infinity, m.currentTime + d));
  };

  return (
    <div className={`media-player ${isVideo ? 'is-video' : 'is-audio'}`}>
      {isVideo ? <video {...common} /> : <audio {...common} />}
      {!isVideo && <Cava media={mediaRef} playing={playing} progress={duration ? time / duration : 0} onSeek={seekTo} />}
      {error && <div className="terminal-alert terminal-alert-error small">{error}</div>}
      <div className="media-controls">
        <button className="btn btn-ghost btn-small media-play" title={playing ? 'Pause (Space in the player)' : 'Play'} onClick={toggle} data-media="play">
          {playing ? '❚❚' : '▶'}
        </button>
        <button className="btn btn-ghost btn-small" title="Back 10 s" onClick={() => skip(-10)}>
          « 10s
        </button>
        <button className="btn btn-ghost btn-small" title="Forward 10 s" onClick={() => skip(10)}>
          10s »
        </button>
        <select className="speed-select" value={speed} onChange={(e) => setSpeed(Number(e.target.value))} title="Playback speed">
          {SPEEDS.map((s) => (
            <option key={s} value={s}>
              {s}×
            </option>
          ))}
        </select>
        {onTimestamp && (
          <button
            className="btn btn-default btn-small"
            title="Insert the current time into the notes"
            onClick={() => onTimestamp(mediaRef.current?.currentTime ?? 0)}
          >
            + Timestamp
          </button>
        )}
        <span className="media-time">
          {formatTime(time)} / {formatTime(duration)}
        </span>
      </div>
    </div>
  );
});
