// A media card: the document/player plus the user's notes about it.
//  - PDF: reader with highlights, notes in a side column.
//  - Audio/video: player on top, notes below; "+ Timestamp" inserts a clickable time link.
import { useEffect, useRef, useState, type ComponentProps } from 'react';
import type { Editor } from '@tiptap/react';
import type { Card } from './tesellia';
import { CardEditor } from './CardEditor';
import { PdfReader } from './pdf/PdfReader';
import { MediaPlayer, formatTime, type MediaPlayerHandle } from './media/MediaPlayer';
import { TranscriptPanel } from './media/TranscriptPanel';
import { insertTimestampLink, timestampClick } from './media/timestamps';
import type { Cue } from './media/transcript';

type Props = ComponentProps<typeof CardEditor> & {
  onCardCreated?(cardId: string): void;
};


export function MediaCardView({ onCardCreated, ...editorProps }: Props) {
  const [card, setCard] = useState<Card | null>(null);
  const [notesOpen, setNotesOpen] = useState(true);
  const [time, setTime] = useState(0);
  const player = useRef<MediaPlayerHandle>(null);
  const editor = useRef<Editor | null>(null);

  useEffect(() => {
    window.tesellia.cards.get(editorProps.id).then(setCard, () => {});
  }, [editorProps.id]);

  if (!card) return null;

  function insertTimestamp(seconds: number) {
    if (editor.current) insertTimestampLink(editor.current, seconds);
  }

  /** Quote a transcript line in the notes, with its timestamp. */
  function quoteCue(cue: Cue) {
    const ed = editor.current;
    if (!ed) return;
    const t = Math.floor(cue.start * 10) / 10;
    ed.chain()
      .focus('end')
      .insertContent({
        type: 'blockquote',
        content: [
          {
            type: 'paragraph',
            content: [
              { type: 'text', text: `[${formatTime(t)}]`, marks: [{ type: 'link', attrs: { href: `#t=${t}` } }] },
              { type: 'text', text: ` ${cue.text}` },
            ],
          },
        ],
      })
      .run();
  }

  // Clicking a timestamp link seeks the player instead of navigating.
  function onClickCapture(e: React.MouseEvent) {
    const t = timestampClick(e);
    if (t !== null) player.current?.seek(t);
  }

  const notes = (
    <div className="media-notes" onClickCapture={onClickCapture}>
      <CardEditor
        {...editorProps}
        notesPlaceholder={card.kind === 'pdf' ? 'Notes about this document…' : 'Notes… use “+ Timestamp” to link moments'}
        onEditor={(ed) => (editor.current = ed)}
      />
    </div>
  );

  if (card.kind === 'pdf') {
    return (
      <div className={`media-card media-pdf ${notesOpen ? '' : 'notes-closed'}`}>
        <div className="media-main">
          <PdfReader card={card} onCardCreated={onCardCreated} />
        </div>
        <button className="btn btn-ghost btn-small notes-toggle" onClick={() => setNotesOpen((o) => !o)} title="Show/hide notes">
          {notesOpen ? 'Notes ›' : '‹ Notes'}
        </button>
        {notesOpen && notes}
      </div>
    );
  }

  const player_ = <MediaPlayer ref={player} card={card} onTimestamp={insertTimestamp} onTime={setTime} />;
  const transcript = <TranscriptPanel card={card} time={time} onSeek={(s) => player.current?.seek(s)} onQuote={quoteCue} onCard={setCard} />;
  // Video: the player (and transcript) on the left half, the notes on the right half.
  if (card.kind === 'video') {
    return (
      <div className="media-card media-av media-video">
        <div className="media-side">
          {player_}
          {transcript}
        </div>
        {notes}
      </div>
    );
  }
  return (
    <div className="media-card media-av">
      {player_}
      {transcript}
      {notes}
    </div>
  );
}
