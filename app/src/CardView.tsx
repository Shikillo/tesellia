// Opens any card: plain notes in the card editor, PDF/audio/video cards in the media view.
import { useEffect, useState, type ComponentProps } from 'react';
import type { CardKind } from './tesellia';
import { CardEditor } from './CardEditor';
import { MediaCardView } from './MediaCardView';
import { WebCardView } from './web/WebCardView';
import { ProgramCardView } from './programs/ProgramCardView';

type Props = ComponentProps<typeof CardEditor> & {
  onCardCreated?(cardId: string): void;
};

export function CardView(props: Props) {
  const [kind, setKind] = useState<CardKind | null>(null);
  useEffect(() => {
    setKind(null);
    window.tesellia.cards.get(props.id).then((c) => setKind(c?.kind ?? 'note'), () => setKind('note'));
  }, [props.id]);
  if (!kind) return null;
  if (kind === 'web') return <WebCardView {...props} />;
  if (kind === 'program') return <ProgramCardView {...props} />;
  return kind === 'pdf' || kind === 'audio' || kind === 'video' ? <MediaCardView {...props} /> : <CardEditor {...props} />;
}
